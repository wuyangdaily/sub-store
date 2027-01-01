import { describe, expect, it } from "vitest";
import {
  chacha20Block,
  chacha20Poly1305Decrypt,
  chacha20Poly1305Encrypt,
  decryptAge,
  deriveAgePublicKey,
  encryptAgeArmored,
  generateAgeKeyPair,
  parseAgeRecipient,
  poly1305Tag,
  x25519,
} from "../src/lib/age";
import {
  mlkem768Decaps,
  mlkem768EncapsInternal,
  mlkem768KeyGenInternal,
  sha3_256,
  shake128,
  shake256,
} from "../src/lib/mlkem";

const hex = (value: string) =>
  Uint8Array.from(value.match(/../g)!.map((byte) => parseInt(byte, 16)));
const toHex = (bytes: Uint8Array) =>
  [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");

describe("age crypto primitives", () => {
  it("matches the RFC 7748 X25519 test vector", () => {
    const result = x25519(
      hex("a546e36bf0527c9d3b16154b82465edd62144c0ac1fc5a18506a2244ba449ac4"),
      hex("e6db6867583030db3594c1a424b15f7c726624ec26b3353b10a903a6d0ab1c4c"),
    );
    expect(toHex(result)).toBe("c3da55379de9c6908e94ea4df28d084f32eccf03491c71f754b4075577a28552");
  });

  it("matches the RFC 8439 ChaCha20 block test vector", () => {
    const key = hex("000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f");
    const nonce = hex("000000090000004a00000000");
    expect(toHex(chacha20Block(key, nonce, 1))).toBe(
      "10f1e7e4d13b5915500fdd1fa32071c4c7d1f4c733c068030422aa9ac3d46c4e" +
        "d2826446079faa0914c2d705d98b02a2b5129cd1de164eb9cbd083e8a2503c4e",
    );
  });

  it("matches the RFC 8439 Poly1305 test vector", () => {
    const key = hex("85d6be7857556d337f4452fe42d506a80103808afb0db2fd4abff6af4149f51b");
    const tag = poly1305Tag(key, new TextEncoder().encode("Cryptographic Forum Research Group"));
    expect(toHex(tag)).toBe("a8061dc1305136c6c22b8baf0c0127a9");
  });

  it("ChaCha20-Poly1305 AEAD round-trips and rejects tampering", () => {
    const key = hex("808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f");
    const nonce = hex("070000004041424344454647");
    const aad = hex("50515253c0c1c2c3c4c5c6c7");
    const plaintext = new TextEncoder().encode("age aead test");
    const sealed = chacha20Poly1305Encrypt(key, nonce, plaintext, aad);
    expect(chacha20Poly1305Decrypt(key, nonce, sealed, aad)).toEqual(plaintext);
    const tampered = new Uint8Array(sealed);
    tampered[0] ^= 1;
    expect(() => chacha20Poly1305Decrypt(key, nonce, tampered, aad)).toThrow(
      /authentication tag mismatch/,
    );
  });
});

describe("age file encryption", () => {
  it("generates a key pair whose public key derives from the secret key", () => {
    const pair = generateAgeKeyPair();
    expect(pair["age-public-key"]).toMatch(/^age1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{58}$/);
    expect(pair["age-secret-key"]).toMatch(
      /^AGE-SECRET-KEY-1[QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L]{58}$/,
    );
    expect(deriveAgePublicKey(pair["age-secret-key"])).toBe(pair["age-public-key"]);
    expect(parseAgeRecipient(pair["age-public-key"])).toHaveLength(32);
  });

  it("encrypts armored and decrypts back, including multi-chunk payloads", async () => {
    const pair = generateAgeKeyPair();
    for (const size of [0, 5, 64 * 1024, 64 * 1024 + 123]) {
      const plaintext = new Uint8Array(size).map((_, index) => index % 251);
      const armored = await encryptAgeArmored(plaintext, pair["age-public-key"]);
      expect(armored.startsWith("-----BEGIN AGE ENCRYPTED FILE-----\n")).toBe(true);
      expect(armored.trimEnd().endsWith("-----END AGE ENCRYPTED FILE-----")).toBe(true);
      expect(await decryptAge(armored, pair["age-secret-key"])).toEqual(plaintext);
    }
  });

  it("rejects wrong identity, tampered armor, and invalid recipients", async () => {
    const pair = generateAgeKeyPair();
    const other = generateAgeKeyPair();
    const armored = await encryptAgeArmored(
      new TextEncoder().encode("secret nodes"),
      pair["age-public-key"],
    );
    await expect(decryptAge(armored, other["age-secret-key"])).rejects.toThrow(
      /no recipient stanza matched/,
    );
    const lines = armored.split("\n");
    lines[2] = (lines[2][0] === "A" ? "B" : "A") + lines[2].slice(1);
    await expect(decryptAge(lines.join("\n"), pair["age-secret-key"])).rejects.toThrow(
      /age|Invalid/,
    );
    await expect(encryptAgeArmored(new Uint8Array(1), "age1invalid")).rejects.toThrow(
      /Invalid age/,
    );
    await expect(encryptAgeArmored(new Uint8Array(1), "age1pq1" + "q".repeat(100))).rejects.toThrow(
      /Invalid/,
    );
    expect(() => deriveAgePublicKey("AGE-SECRET-KEY-PQ-1QQQ")).toThrow(/Invalid age/);
  });
});

describe("age output encryption over HTTP", () => {
  it("encrypts downloads when age-public-key is set and errors on a bad key", async () => {
    const { exports: workerExports } = await import("cloudflare:workers");
    const request = (path: string, init: RequestInit = {}, admin = true) => {
      const headers = new Headers(init.headers);
      if (admin) headers.set("authorization", "Bearer test-admin-token");
      return workerExports.default.fetch(
        new Request(`https://example.com${path}`, { ...init, headers }),
      );
    };
    const pair = generateAgeKeyPair();
    const create = await request("/api/sources", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "age-source",
        name: "Age Source",
        type: "local",
        content: "trojan://password@example.com:443#Age%20Node",
        meta: { "age-public-key": pair["age-public-key"] },
      }),
    });
    expect(create.status).toBe(200);

    const download = await request(
      "/download/source/age-source/json/test-download-token",
      {},
      false,
    );
    expect(download.status).toBe(200);
    const body = await download.text();
    expect(body.startsWith("-----BEGIN AGE ENCRYPTED FILE-----")).toBe(true);
    expect(body).not.toContain("Age Node");
    const plain = new TextDecoder().decode(await decryptAge(body, pair["age-secret-key"]));
    expect(plain).toContain("Age Node");

    const keyPair = await request("/api/utils/age/key-pair", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "x25519" }),
    });
    expect(keyPair.status).toBe(200);
    const hybrid = await request("/api/utils/age/key-pair", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "mlkem768-x25519" }),
    });
    expect(hybrid.status).toBe(200);
    const hybridPair = ((await hybrid.json()) as { data: Record<string, string> }).data;
    expect(hybridPair["age-public-key"]).toMatch(/^age1pq1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]+$/);
    expect(hybridPair["age-secret-key"]).toMatch(
      /^AGE-SECRET-KEY-PQ-1[QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L]{58}$/,
    );
    expect(deriveAgePublicKey(hybridPair["age-secret-key"])).toBe(hybridPair["age-public-key"]);

    const patch = await request("/api/sources/age-source", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ meta: { "age-public-key": "age1invalid" } }),
    });
    expect(patch.status).toBe(200);
    const badDownload = await request(
      "/download/source/age-source/json/test-download-token",
      {},
      false,
    );
    expect(badDownload.status).toBe(500);
    expect(await badDownload.text()).not.toContain("Age Node");
  });
});

describe("MLKEM768-X25519 hybrid age recipient", () => {
  it("matches FIPS 202 SHA3-256 / SHAKE empty-input vectors", () => {
    expect(toHex(sha3_256(new Uint8Array(0)))).toBe(
      "a7ffc6f8bf1ed76651c14756a061d662f580ff4de43b49fa82d80a4b80f8434a",
    );
    expect(toHex(shake128(new Uint8Array(0), 32))).toBe(
      "7f9c2ba4e88f827d616045507605853ed73b8093f6efbc88eb1a6eacfa66ef26",
    );
    expect(toHex(shake256(new Uint8Array(0), 32))).toBe(
      "46b9dd2b0ba88d13233b3feb743eeb243fcd52ea62b81b82b50c27646ed5762f",
    );
  });

  it("ML-KEM-768 encaps/decaps round-trips with implicit rejection", () => {
    const seed = new Uint8Array(64).map((_, index) => index);
    const { ek, dk } = mlkem768KeyGenInternal(seed);
    expect(ek).toHaveLength(1184);
    const { sharedSecret, ciphertext } = mlkem768EncapsInternal(ek, new Uint8Array(32).fill(7));
    expect(ciphertext).toHaveLength(1088);
    expect(mlkem768Decaps(dk, ciphertext)).toEqual(sharedSecret);
    const tampered = new Uint8Array(ciphertext);
    tampered[0] ^= 1;
    expect(mlkem768Decaps(dk, tampered)).not.toEqual(sharedSecret);
  });

  it("derives the C2SP age specification example recipient from its identity", () => {
    // Example identity/recipient pair from the C2SP age specification,
    // MLKEM768-X25519 recipient type section.
    const identity =
      "AGE-SECRET-KEY-PQ-1XX76JRALNLXDMEW0CRK45QMCCH4X06SE84UN3VPM33W6HWDX0H3SK3ZQFR";
    const recipient =
      "age1pq1x34nzsvr0rxjsgdn8zgyhfe8j7ceq5r9rdelkjuh3y235jzxshfg87pzf5zrqtzdxz95paef6caq5aapdmwjjqpjfdyxnzr2zampc3uxy0dg4z2n2gm9su72p0pc3u0jvev55l694v78snxg3yzvcl7yda0eyytqj6a0ec477lnhcy5hzpz4zq3pxanve4cn62gqj3pjy5lqj9c6kyj4v2z8alktn8zh99970x79gjkv7522hv9kfz35zsnxhsx8wwtmu9cy3ftzjgwcp4sshn3llnylnpdsyz5jm72vefv4x5vfwytrefxg4wq3mv42wcrvkj742479zrxzpvp2p3e9fed9f0739vcu80r7ma28qfhnvlv4gfzel9q654dj3zmuvvz893azhxdvs9fxd0r7jzchzcfcs5mkyyjxhw0n2z6dvp9yn9qfdp29h0azxqyjw6v7fhyuzj7zel0uq6j9rd7wgrpz7mf5dnj43jwsgvrc8qcnhy7tu6dkdujuxzkp9xj43xe8h92ktre2a3u3s8mm5mrp9nr9pwkgtz4mdlq9hgn4fps4k57ff6wddn2fy23t47sm20r8km8sd2pcyyafnet8f0dajsrlyjeah4n3mssr6aseevuuskdvq5lzguyvpgwpta742c6698vgutzqgny8usfg0w2he7kq5vyxjd0f9hqg8xk26y9e4th0gezq92q4cpp5p2y9hf5f2cje5l0c3sa3a2qxmm38pxxvhxh99yzmfz0zk7r2s64nnwjhkfgfr3gf8xnmppcgmaykvh5sh6g7vk9790rf8ws0axmr2t7z8aae5fq2029uvcn2ghgt4fu4wgwdc0k0cz52qkvwmuzj8p8k5jgf3xzk5zmrkavjekjrpeq408xz3zxazwkc6tyfmhayrkfpjhwtz5mp8j8guqe43k2q6m2kte03vrw27y3wmqyu5etmt9dnkwcnnpmu9gz9dekfhdevf42ucshphnrk38ra6hx8w5f8q5ru0xdhrjxmwqf6cused7zc5xvq43r0zscjglpwlptpwydhqw64xz7ptjdyeyzpq2zkxtmzg29gzjpvzva4d3l0cenn9xs297wf4y4ukwrunf57xj6pm7nvrkwvtrt8hwcmgv8x7ajw7258ugf9wvkmk4052ekg87tw5vnx8nq2swyzv77v8yqlwsenvamr0zssknwts8rrhfuwj7ykysnq9jxy0uv3kuyt22djszjdtvpz6d0s0kwh8ryynddzud92emeyvvyqktd0jtj7rvvg5gch25v8smlvny3kvn5gagyz475ze2y6q466xqmz2n3hs77lddeqyta2nch5k2u5yacuk9ywnwfdzvyejnucz724hj77hrrmakm7pr3kxsrxq22ejexlud9fy2kdqmkg5yncz7jm5wv2qjk5w5kvcpqsry2yqffh2la52dxfjkjq5rzhjzeyn6dupn0qwtyv7s4lwg3xdarsdlwe2y3tujy480y7z39q259fzx6jhd2j0f5hagqpcpees7hzc2yrk5cy788uk3s7qvp5cpepx24gvws3m2g433exgwppnkjscec8qu4y9z9r7vccexjcjaen42245lmgmxmuavg9alej92322gvvyy2t6267v09ch64y0m53jff0vjj96s0ypk60hr3jw4myd6m5hpn3xjstx7tl2szhpr5qe8jj08ydjc4wy2rch2fhuy3pdfjax5awe9j99ly5hkntzz9fe5zatgjvzdd0kgtxs25njnajyf6ssekp7gelxquusn4pt25czh3scj68kq79wdn5tgm6yvm9nzavrg043x3msnygf8dweknw5jmqd0uvny6ttsn09508k0c55zfnegrm9efhxpfqdkmhh6gjtqmwze9pyyzk3tlhl53k2ykx3qheyty7saeq0d3fzv49zc0k";
    expect(parseAgeRecipient(recipient)).toHaveLength(1216);
    expect(deriveAgePublicKey(identity)).toBe(recipient);
  });

  it("generates hybrid pairs and encrypts/decrypts armored output", async () => {
    const pair = generateAgeKeyPair("mlkem768-x25519");
    expect(pair["age-public-key"]).toMatch(/^age1pq1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]+$/);
    expect(pair["age-secret-key"]).toMatch(
      /^AGE-SECRET-KEY-PQ-1[QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L]{58}$/,
    );
    expect(deriveAgePublicKey(pair["age-secret-key"])).toBe(pair["age-public-key"]);
    for (const size of [0, 5, 64 * 1024 + 123]) {
      const plaintext = new Uint8Array(size).map((_, index) => index % 251);
      const armored = await encryptAgeArmored(plaintext, pair["age-public-key"]);
      expect(armored.startsWith("-----BEGIN AGE ENCRYPTED FILE-----\n")).toBe(true);
      const binary = atob(armored.split("\n").slice(1, -2).join(""));
      expect(binary).toContain("-> mlkem768x25519 ");
      expect(await decryptAge(armored, pair["age-secret-key"])).toEqual(plaintext);
    }
    const other = generateAgeKeyPair("mlkem768-x25519");
    const armored = await encryptAgeArmored(
      new TextEncoder().encode("secret"),
      pair["age-public-key"],
    );
    await expect(decryptAge(armored, other["age-secret-key"])).rejects.toThrow(
      /no recipient stanza matched/,
    );
    await expect(decryptAge(armored, generateAgeKeyPair()["age-secret-key"])).rejects.toThrow(
      /no recipient stanza matched/,
    );
  });
});
