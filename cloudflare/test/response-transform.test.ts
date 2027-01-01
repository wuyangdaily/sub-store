import { describe, expect, it } from "vitest";
import { applyResponseTransforms, validateResponseActions } from "../src/lib/response-transform";
import { previewSubscription } from "../src/lib/subscription";
import type { FilterRule, SubscriptionSource } from "../src/types";

const state = () => ({
  status: 200,
  headers: new Headers({
    "content-type": "text/yaml; charset=utf-8",
    "x-powered-by": "sub-store",
    "content-length": "4",
  }),
  body: "body",
});

describe("response transform shortcut script", () => {
  it("applies status, header set/remove and body wrap in order", () => {
    const result = applyResponseTransforms(
      [
        {
          type: "response",
          script: [
            "// Modify Response",
            "$res.status = 201",
            "$res.header['X-Custom'] = 'new'",
            "$res.header['X-Powered-By'] = undefined // removeHeader",
            "$res.body = 'pre\\n' + $res.body + '\\npost'",
          ].join("\n"),
        },
      ],
      state(),
    );
    expect(result.status).toBe(201);
    expect(result.headers.get("x-custom")).toBe("new");
    expect(result.headers.get("x-powered-by")).toBeNull();
    expect(result.headers.get("content-length")).toBeNull();
    expect(result.body).toBe("pre\nbody\npost");
  });

  it("supports headers alias, dot form, numeric values and body replace", () => {
    const result = applyResponseTransforms(
      [
        {
          type: "response",
          script:
            "$res.headers['profile-update-interval'] = 24; $res.header.X-Num = 1.5; $res.body = `replaced`",
        },
      ],
      state(),
    );
    expect(result.headers.get("profile-update-interval")).toBe("24");
    expect(result.headers.get("x-num")).toBe("1.5");
    expect(result.body).toBe("replaced");
  });

  it("later actions and statements win", () => {
    const result = applyResponseTransforms(
      [
        { type: "response", script: "$res.header['X-A'] = '1'\n$res.status = 202" },
        { type: "response", headers: { "x-a": null }, status: 203 },
      ],
      state(),
    );
    expect(result.status).toBe(203);
    expect(result.headers.get("x-a")).toBeNull();
  });

  it("ignores non-response filters and empty actions", () => {
    const input = state();
    expect(applyResponseTransforms([{ type: "sort", direction: "asc" }], input)).toBe(input);
    const result = applyResponseTransforms(
      [{ type: "response", script: "// only a comment\n" }],
      state(),
    );
    expect(result.body).toBe("body");
    expect(result.status).toBe(200);
  });
});

describe("response transform cache-control protection", () => {
  it("cannot override or delete the server cache-control", () => {
    const input = state();
    input.headers.set("cache-control", "no-store");
    const result = applyResponseTransforms(
      [
        { type: "response", script: "$res.header['Cache-Control'] = 'public, max-age=3600'" },
        { type: "response", headers: { "cache-control": null } },
      ],
      input,
    );
    expect(result.headers.get("cache-control")).toBe("no-store");
  });

  it("cannot introduce cache-control when the server set none", () => {
    const result = applyResponseTransforms(
      [{ type: "response", headers: { "cache-control": "public" } }],
      state(),
    );
    expect(result.headers.get("cache-control")).toBeNull();
  });
});

describe("response transform structured fields", () => {
  it("applies status/headers/body/bodyPrefix/bodySuffix", () => {
    const result = applyResponseTransforms(
      [
        {
          type: "response",
          status: 418,
          headers: { "X-Tea": "green", "x-powered-by": null },
          body: "core",
          bodyPrefix: "<",
          bodySuffix: ">",
        },
      ],
      state(),
    );
    expect(result.status).toBe(418);
    expect(result.headers.get("x-tea")).toBe("green");
    expect(result.headers.get("x-powered-by")).toBeNull();
    expect(result.body).toBe("<core>");
  });
});

describe("response transform validation", () => {
  const invalid: Array<[string, FilterRule, string]> = [
    ["status out of range", { type: "response", status: 99 }, "between 200 and 599"],
    ["status in script", { type: "response", script: "$res.status = 600" }, "between 200 and 599"],
    ["bad header name", { type: "response", headers: { "bad name": "x" } }, "invalid header name"],
    [
      "header line break",
      { type: "response", headers: { "X-A": "a\r\nInjected: 1" } },
      "line breaks",
    ],
    [
      "remote link",
      { type: "response", mode: "link", content: "https://example.com/res.js" },
      "remote link scripts are not executed",
    ],
    [
      "transformFunction",
      { type: "response", script: "async function transformFunction(res) { return res }" },
      "transformFunction is not executed",
    ],
    [
      "arbitrary JS",
      { type: "response", script: "$res.body = fetch('https://example.com')" },
      "must be assigned a string literal",
    ],
    [
      "arguments",
      { type: "response", script: "$res.status = 200", arguments: { a: "1" } },
      "$arguments",
    ],
    [
      "template interpolation",
      { type: "response", script: "$res.body = `${$res.body}`" },
      "template interpolation",
    ],
    [
      "body twice",
      { type: "response", script: "$res.body = $res.body + $res.body" },
      "at most once",
    ],
  ];
  for (const [name, filter, message] of invalid) {
    it(`rejects ${name} explicitly`, () => {
      expect(validateResponseActions([filter])).toContain(message);
      expect(() => applyResponseTransforms([filter], state())).toThrow(message);
    });
  }

  it("rejects a null-body status with a body at apply time", () => {
    expect(() => applyResponseTransforms([{ type: "response", status: 204 }], state())).toThrow(
      "cannot carry a body",
    );
    const emptied = applyResponseTransforms(
      [{ type: "response", script: "$res.status = 204\n$res.body = ''" }],
      state(),
    );
    expect(emptied.status).toBe(204);
    expect(emptied.body).toBe("");
  });

  it("caps the number of response actions", () => {
    const many: FilterRule[] = Array.from({ length: 9 }, () => ({ type: "response", status: 200 }));
    expect(validateResponseActions(many)).toContain("At most 8");
  });
});

describe("response transform preview semantics", () => {
  const source: SubscriptionSource = {
    id: "a",
    name: "A",
    type: "local",
    url: "",
    content: "trojan://password@example.com:443#Node%20A",
    enabled: true,
  };

  it("preview does not execute the transform but keeps nodes intact", async () => {
    const result = await previewSubscription({
      source: { ...source, filters: [{ type: "response", status: 500, body: "nope" }] },
      sources: [{ ...source, filters: [{ type: "response", status: 500, body: "nope" }] }],
    });
    expect(result.processed.map((node) => node.name)).toEqual(["Node A"]);
  });

  it("preview surfaces invalid response actions explicitly", async () => {
    const filters = [
      { type: "response", mode: "link", content: "https://example.com/res.js" },
    ] as FilterRule[];
    await expect(
      previewSubscription({
        source: { ...source, filters },
        sources: [{ ...source, filters }],
      }),
    ).rejects.toThrow("remote link scripts are not executed");
  });
});
