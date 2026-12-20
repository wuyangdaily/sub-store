import type { RoutingTemplateConfig, TemplateRecord } from "../types";

export const DEFAULT_TEMPLATE_ID = "acl4ssr-mihomo";

const TEST_URL = "https://www.gstatic.com/generate_204";

const baseGroups = [
  { name: "🚀 节点选择", type: "select", proxies: ["♻️ 自动选择", "🚀 手动切换", "DIRECT"] },
  { name: "♻️ 自动选择", type: "url-test", proxies: ["$all"], url: TEST_URL, interval: 300, tolerance: 50 },
  { name: "🚀 手动切换", type: "select", proxies: ["$all"] },
  { name: "🌏 国外媒体", type: "select", proxies: ["🚀 节点选择", "♻️ 自动选择", "🚀 手动切换", "DIRECT"] },
  { name: "💬 AI 服务", type: "select", proxies: ["🚀 节点选择", "♻️ 自动选择", "🚀 手动切换", "DIRECT"] },
  { name: "Ⓜ️ 微软服务", type: "select", proxies: ["DIRECT", "🚀 节点选择", "♻️ 自动选择"] },
  { name: "🍎 苹果服务", type: "select", proxies: ["DIRECT", "🚀 节点选择", "♻️ 自动选择"] },
  { name: "🎯 全球直连", type: "select", proxies: ["DIRECT", "🚀 节点选择"] },
  { name: "🛑 全球拦截", type: "select", proxies: ["REJECT", "DIRECT"] },
  { name: "🐟 漏网之鱼", type: "select", proxies: ["🚀 节点选择", "DIRECT"] },
];

const defaultDns = {
  enable: true,
  ipv6: false,
  "enhanced-mode": "fake-ip",
  nameserver: ["https://doh.pub/dns-query", "https://dns.alidns.com/dns-query"],
};

function provider(url: string, behavior: "domain" | "ipcidr" | "classical" = "classical") {
  return {
    type: "http",
    behavior,
    ...(url.endsWith(".list") ? { format: "text" } : {}),
    url,
    path: `./ruleset/${url.split("/").pop() || "ruleset"}`,
    interval: 86400,
  };
}

function acl4ssrRaw(name: string) {
  return `https://raw.githubusercontent.com/ACL4SSR/ACL4SSR/master/Clash/${name}.list`;
}

function loyalSoldier(name: string) {
  return `https://cdn.jsdelivr.net/gh/Loyalsoldier/clash-rules@release/${name}.txt`;
}

function blackmatrix(name: string) {
  return `https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/rule/Clash/${name}/${name}.yaml`;
}

const mihomoBase: Omit<RoutingTemplateConfig, "ruleProviders" | "rules"> = {
  mixedPort: 7890,
  allowLan: false,
  mode: "rule",
  logLevel: "info",
  dns: defaultDns,
  proxyGroups: baseGroups,
};

export const MIHOMO_BASIC_TEMPLATE: RoutingTemplateConfig = {
  ...mihomoBase,
  ruleProviders: {},
  rules: [
    "DOMAIN-SUFFIX,openai.com,💬 AI 服务",
    "DOMAIN-SUFFIX,chatgpt.com,💬 AI 服务",
    "DOMAIN-SUFFIX,anthropic.com,💬 AI 服务",
    "DOMAIN-SUFFIX,claude.ai,💬 AI 服务",
    "DOMAIN-SUFFIX,netflix.com,🌏 国外媒体",
    "DOMAIN-SUFFIX,youtube.com,🌏 国外媒体",
    "DOMAIN-SUFFIX,googlevideo.com,🌏 国外媒体",
    "GEOIP,CN,🎯 全球直连",
    "MATCH,🐟 漏网之鱼",
  ],
};

export const ACL4SSR_TEMPLATE: RoutingTemplateConfig = {
  ...mihomoBase,
  ruleProviders: {
    LocalAreaNetwork: provider(acl4ssrRaw("LocalAreaNetwork")),
    UnBan: provider(acl4ssrRaw("UnBan")),
    BanAD: provider(acl4ssrRaw("BanAD")),
    BanProgramAD: provider(acl4ssrRaw("BanProgramAD")),
    GoogleCN: provider(acl4ssrRaw("GoogleCN")),
    SteamCN: provider(acl4ssrRaw("Ruleset/SteamCN")),
    Microsoft: provider(acl4ssrRaw("Microsoft")),
    Apple: provider(acl4ssrRaw("Apple")),
    Telegram: provider(acl4ssrRaw("Telegram")),
    OpenAI: provider(blackmatrix("OpenAI")),
    YouTube: provider(acl4ssrRaw("Ruleset/YouTube")),
    Netflix: provider(acl4ssrRaw("Ruleset/Netflix")),
    DisneyPlus: provider(acl4ssrRaw("Ruleset/DisneyPlus")),
    ProxyGFWlist: provider(acl4ssrRaw("ProxyGFWlist")),
    ChinaDomain: provider(acl4ssrRaw("ChinaDomain")),
    ChinaCompanyIp: provider(acl4ssrRaw("ChinaCompanyIp")),
    Download: provider(acl4ssrRaw("Download")),
  },
  rules: [
    "RULE-SET,LocalAreaNetwork,DIRECT",
    "RULE-SET,UnBan,DIRECT",
    "RULE-SET,BanAD,🛑 全球拦截",
    "RULE-SET,BanProgramAD,🛑 全球拦截",
    "RULE-SET,GoogleCN,DIRECT",
    "RULE-SET,SteamCN,DIRECT",
    "RULE-SET,Microsoft,Ⓜ️ 微软服务",
    "RULE-SET,Apple,🍎 苹果服务",
    "RULE-SET,Telegram,🚀 节点选择",
    "RULE-SET,OpenAI,💬 AI 服务",
    "RULE-SET,YouTube,🌏 国外媒体",
    "RULE-SET,Netflix,🌏 国外媒体",
    "RULE-SET,DisneyPlus,🌏 国外媒体",
    "RULE-SET,ProxyGFWlist,🚀 节点选择",
    "RULE-SET,ChinaDomain,DIRECT",
    "RULE-SET,ChinaCompanyIp,DIRECT",
    "RULE-SET,Download,DIRECT",
    "GEOIP,CN,🎯 全球直连",
    "MATCH,🐟 漏网之鱼",
  ],
};

const loyalSoldierProviders = {
  reject: provider(loyalSoldier("reject"), "domain"),
  icloud: provider(loyalSoldier("icloud"), "domain"),
  apple: provider(loyalSoldier("apple"), "domain"),
  google: provider(loyalSoldier("google"), "domain"),
  proxy: provider(loyalSoldier("proxy"), "domain"),
  direct: provider(loyalSoldier("direct"), "domain"),
  private: provider(loyalSoldier("private"), "domain"),
  gfw: provider(loyalSoldier("gfw"), "domain"),
  greatfire: provider(loyalSoldier("greatfire"), "domain"),
  "tld-not-cn": provider(loyalSoldier("tld-not-cn"), "domain"),
  telegramcidr: provider(loyalSoldier("telegramcidr"), "ipcidr"),
  cncidr: provider(loyalSoldier("cncidr"), "ipcidr"),
  lancidr: provider(loyalSoldier("lancidr"), "ipcidr"),
  applications: provider(loyalSoldier("applications"), "classical"),
};

export const LOYALSOLDIER_WHITELIST_TEMPLATE: RoutingTemplateConfig = {
  ...mihomoBase,
  ruleProviders: loyalSoldierProviders,
  rules: [
    "RULE-SET,reject,🛑 全球拦截",
    "RULE-SET,icloud,DIRECT",
    "RULE-SET,apple,DIRECT",
    "RULE-SET,google,🚀 节点选择",
    "RULE-SET,proxy,🚀 节点选择",
    "RULE-SET,direct,DIRECT",
    "RULE-SET,private,DIRECT",
    "RULE-SET,gfw,🚀 节点选择",
    "RULE-SET,greatfire,🚀 节点选择",
    "RULE-SET,tld-not-cn,🚀 节点选择",
    "RULE-SET,telegramcidr,🚀 节点选择",
    "RULE-SET,cncidr,DIRECT",
    "RULE-SET,lancidr,DIRECT",
    "RULE-SET,applications,DIRECT",
    "GEOIP,CN,DIRECT",
    "MATCH,🚀 节点选择",
  ],
};

export const LOYALSOLDIER_BLACKLIST_TEMPLATE: RoutingTemplateConfig = {
  ...LOYALSOLDIER_WHITELIST_TEMPLATE,
  rules: [
    "RULE-SET,reject,🛑 全球拦截",
    "RULE-SET,private,DIRECT",
    "RULE-SET,lancidr,DIRECT",
    "RULE-SET,cncidr,DIRECT",
    "RULE-SET,direct,DIRECT",
    "RULE-SET,applications,DIRECT",
    "RULE-SET,icloud,DIRECT",
    "RULE-SET,apple,DIRECT",
    "RULE-SET,google,🚀 节点选择",
    "RULE-SET,proxy,🚀 节点选择",
    "RULE-SET,gfw,🚀 节点选择",
    "RULE-SET,greatfire,🚀 节点选择",
    "RULE-SET,tld-not-cn,🚀 节点选择",
    "RULE-SET,telegramcidr,🚀 节点选择",
    "GEOIP,CN,DIRECT",
    "MATCH,DIRECT",
  ],
};

export const AI_STREAMING_TEMPLATE: RoutingTemplateConfig = {
  ...mihomoBase,
  ruleProviders: {
    OpenAI: provider(blackmatrix("OpenAI")),
    Claude: provider(blackmatrix("Claude")),
    Gemini: provider(blackmatrix("Gemini")),
    YouTube: provider(blackmatrix("YouTube")),
    Netflix: provider(blackmatrix("Netflix")),
    Disney: provider(blackmatrix("Disney")),
    Spotify: provider(blackmatrix("Spotify")),
    Telegram: provider(blackmatrix("Telegram")),
    GitHub: provider(blackmatrix("GitHub")),
    China: provider(blackmatrix("China")),
  },
  rules: [
    "RULE-SET,OpenAI,💬 AI 服务",
    "RULE-SET,Claude,💬 AI 服务",
    "RULE-SET,Gemini,💬 AI 服务",
    "RULE-SET,YouTube,🌏 国外媒体",
    "RULE-SET,Netflix,🌏 国外媒体",
    "RULE-SET,Disney,🌏 国外媒体",
    "RULE-SET,Spotify,🌏 国外媒体",
    "RULE-SET,Telegram,🚀 节点选择",
    "RULE-SET,GitHub,🚀 节点选择",
    "RULE-SET,China,DIRECT",
    "GEOIP,CN,🎯 全球直连",
    "MATCH,🐟 漏网之鱼",
  ],
};

const labelMap: Record<string, string> = {
  "🚀 节点选择": "节点选择",
  "♻️ 自动选择": "自动选择",
  "🚀 手动切换": "手动切换",
  "🌏 国外媒体": "国外媒体",
  "💬 AI 服务": "AI 服务",
  "Ⓜ️ 微软服务": "微软服务",
  "🍎 苹果服务": "苹果服务",
  "🎯 全球直连": "全球直连",
  "🛑 全球拦截": "全球拦截",
  "🐟 漏网之鱼": "漏网之鱼",
};

function withoutEmojiLabels(input: unknown): unknown {
  if (typeof input === "string") {
    return Object.entries(labelMap).reduce((text, [from, to]) => text.replaceAll(from, to), input);
  }
  if (Array.isArray(input)) return input.map(withoutEmojiLabels);
  if (input && typeof input === "object") {
    return Object.fromEntries(Object.entries(input).map(([key, value]) => [key, withoutEmojiLabels(value)]));
  }
  return input;
}

export const ACL4SSR_NO_EMOJI_TEMPLATE = withoutEmojiLabels(ACL4SSR_TEMPLATE) as RoutingTemplateConfig;

export const DAILY_TEMPLATE: RoutingTemplateConfig = {
  "mixedPort": 7890,
  "allowLan": false,
  "mode": "rule",
  "logLevel": "info",
  "dns": {
    "enable": true,
    "ipv6": false,
    "default-nameserver": [
      "tcp://223.5.5.5",
      "tls://223.5.5.5",
      "119.29.29.29"
    ],
    "enhanced-mode": "fake-ip",
    "fake-ip-range": "198.18.0.1/16",
    "fake-ip-filter": [
      "*.lan",
      "*.localdomain",
      "*.example",
      "*.invalid",
      "*.localhost",
      "*.test",
      "*.local",
      "*.home.arpa",
      "time.*.com",
      "time.*.gov",
      "time.*.edu.cn",
      "time.*.apple.com",
      "time1.*.com",
      "time2.*.com",
      "time3.*.com",
      "time4.*.com",
      "time5.*.com",
      "time6.*.com",
      "time7.*.com",
      "ntp.*.com",
      "ntp1.*.com",
      "ntp2.*.com",
      "ntp3.*.com",
      "ntp4.*.com",
      "ntp5.*.com",
      "ntp6.*.com",
      "ntp7.*.com",
      "*.time.edu.cn",
      "*.ntp.org.cn",
      "+.pool.ntp.org",
      "time1.cloud.tencent.com",
      "stun.*.*",
      "stun.*.*.*",
      "swscan.apple.com",
      "mesu.apple.com",
      "*.msftconnecttest.com",
      "*.msftncsi.com",
      "*.ipv6.microsoft.com",
      "teredo.*.*.*",
      "teredo.*.*",
      "music.163.com",
      "*.music.163.com",
      "*.126.net",
      "musicapi.taihe.com",
      "music.taihe.com",
      "songsearch.kugou.com",
      "trackercdn.kugou.com",
      "*.kuwo.cn",
      "api-jooxtt.sanook.com",
      "api.joox.com",
      "*.y.qq.com",
      "streamoc.music.tc.qq.com",
      "mobileoc.music.tc.qq.com",
      "isure.stream.qqmusic.qq.com",
      "dl.stream.qqmusic.qq.com",
      "aqqmusic.tc.qq.com",
      "amobile.music.tc.qq.com",
      "localhost.ptlogin2.qq.com",
      "*.xiami.com",
      "*.music.migu.cn",
      "music.migu.cn",
      "+.wotgame.cn",
      "+.wggames.cn",
      "+.wowsgame.cn",
      "+.wargaming.net",
      "*.*.*.srv.nintendo.net",
      "*.*.stun.playstation.net",
      "xbox.*.*.microsoft.com",
      "*.*.xboxlive.com",
      "speedtest.cros.wr.pvp.net",
      "+.jjvip8.com",
      "www.douyu.com",
      "activityapi.huya.com",
      "activityapi.huya.com.w.cdngslb.com",
      "www.bilibili.com",
      "api.bilibili.com",
      "a.w.bilicdn1.com",
      "+.xiaomi.com",
      "+.xiaomi.net",
      "+.xiaoaisound.com",
      "+.miui.com",
      "+.mi.com",
      "+.mijia.tech"
    ],
    "nameserver": [
      "https://dns.alidns.com/dns-query",
      "https://doh.pub/dns-query"
    ]
  },
  "sniffer": {
    "enable": true,
    "force-dns-mapping": true,
    "parse-pure-ip": true,
    "override-destination": true,
    "sniff": {
      "HTTP": {
        "ports": [
          "1-65535"
        ],
        "override-destination": true
      },
      "TLS": {
        "ports": [
          "1-65535"
        ],
        "override-destination": true
      },
      "QUIC": {
        "ports": [
          443,
          8443
        ],
        "override-destination": true
      }
    },
    "force-domain": [
      "+.v2ex.com"
    ],
    "skip-domain": [
      "+.mijia.tech",
      "Mijia Cloud",
      "+.push.apple.com"
    ],
    "skip-dst-address": [
      "127.0.0.0/8",
      "10.0.0.0/8",
      "172.16.0.0/12",
      "192.168.0.0/16",
      "100.64.0.0/10",
      "169.254.0.0/16",
      "224.0.0.0/4"
    ]
  },
  "proxyGroups": [
    {
      "name": "手动选择",
      "icon": "https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/icon/qure/color/Proxy.png",
      "type": "select",
      "proxies": [
        "自动选择",
        "$all"
      ]
    },
    {
      "name": "YouTube",
      "icon": "https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/icon/qure/color/YouTube.png",
      "type": "select",
      "proxies": [
        "手动选择",
        "$all"
      ]
    },
    {
      "name": "Netflix",
      "icon": "https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/icon/qure/color/Netflix.png",
      "type": "select",
      "proxies": [
        "手动选择",
        "$all"
      ]
    },
    {
      "name": "Disney+",
      "icon": "https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/icon/qure/color/Disney.png",
      "type": "select",
      "proxies": [
        "手动选择",
        "$all"
      ]
    },
    {
      "name": "HBO",
      "icon": "https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/icon/qure/color/HBO.png",
      "type": "select",
      "proxies": [
        "手动选择",
        "$all"
      ]
    },
    {
      "name": "PrimeVideo",
      "icon": "https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/icon/qure/color/Prime_Video.png",
      "type": "select",
      "proxies": [
        "手动选择",
        "$all"
      ]
    },
    {
      "name": "Bahamut",
      "icon": "https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/icon/qure/color/Bahamut.png",
      "type": "select",
      "proxies": [
        "手动选择",
        "$all"
      ]
    },
    {
      "name": "Bilibili",
      "icon": "https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/icon/qure/color/bilibili.png",
      "type": "select",
      "proxies": [
        "DIRECT",
        "手动选择",
        "$all"
      ]
    },
    {
      "name": "Ai+",
      "icon": "https://raw.githubusercontent.com/HotKids/Rules/master/Quantumult/X/Images/Color/ChatGPT.png",
      "type": "select",
      "proxies": [
        "手动选择",
        "$all"
      ]
    },
    {
      "name": "Telegram",
      "icon": "https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/icon/qure/color/Telegram.png",
      "type": "select",
      "proxies": [
        "手动选择",
        "$all"
      ]
    },
    {
      "name": "Google",
      "icon": "https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/icon/qure/color/Google_Search.png",
      "type": "select",
      "proxies": [
        "手动选择",
        "$all"
      ]
    },
    {
      "name": "游戏平台+",
      "icon": "https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/icon/qure/color/Steam.png",
      "type": "select",
      "proxies": [
        "DIRECT",
        "手动选择",
        "$all"
      ]
    },
    {
      "name": "Microsoft",
      "icon": "https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/icon/qure/color/Microsoft.png",
      "type": "select",
      "proxies": [
        "DIRECT",
        "手动选择",
        "$all"
      ]
    },
    {
      "name": "Apple",
      "icon": "https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/icon/qure/color/Apple.png",
      "type": "select",
      "proxies": [
        "DIRECT",
        "手动选择",
        "$all"
      ]
    },
    {
      "name": "全球代理",
      "icon": "https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/icon/qure/color/Global.png",
      "type": "select",
      "proxies": [
        "手动选择",
        "$all"
      ]
    },
    {
      "name": "漏网之鱼",
      "icon": "https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/icon/qure/color/Final.png",
      "type": "select",
      "proxies": [
        "手动选择",
        "DIRECT",
        "$all"
      ]
    },
    {
      "name": "自动选择",
      "type": "url-test",
      "icon": "https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/icon/qure/color/Auto.png",
      "proxies": [
        "$all"
      ],
      "url": "http://www.gstatic.com/generate_204",
      "interval": 300,
      "tolerance": 50
    }
  ],
  "ruleProviders": {
    "Local-LAN": {
      "type": "http",
      "behavior": "classical",
      "path": "./providers/rule/Local-LAN.yaml",
      "url": "https://douyin.sslinks.co.in/LM-Firefly/Rules/master/Clash-RuleSet-Classical/Special/Local-LAN.yaml",
      "interval": 21600
    },
    "YouTube": {
      "type": "http",
      "behavior": "classical",
      "path": "./providers/rule/YouTube.yaml",
      "url": "https://douyin.sslinks.co.in/LM-Firefly/Rules/master/Clash-RuleSet-Classical/Global-Services/YouTube.yaml",
      "interval": 21600
    },
    "Netflix": {
      "type": "http",
      "behavior": "classical",
      "path": "./providers/rule/Netflix.yaml",
      "url": "https://douyin.sslinks.co.in/LM-Firefly/Rules/master/Clash-RuleSet-Classical/Global-Services/Netflix.yaml",
      "interval": 21600
    },
    "Disney": {
      "type": "http",
      "behavior": "classical",
      "path": "./providers/rule/Disney.yaml",
      "url": "https://douyin.sslinks.co.in/LM-Firefly/Rules/master/Clash-RuleSet-Classical/Global-Services/Disney.yaml",
      "interval": 21600
    },
    "HBO": {
      "type": "http",
      "behavior": "classical",
      "path": "./providers/rule/HBO.yaml",
      "url": "https://douyin.sslinks.co.in/LM-Firefly/Rules/master/Clash-RuleSet-Classical/Global-Services/HBO.yaml",
      "interval": 21600
    },
    "PrimeVideo": {
      "type": "http",
      "behavior": "classical",
      "path": "./providers/rule/AmazonPrimeVideo.yaml",
      "url": "https://douyin.sslinks.co.in/LM-Firefly/Rules/master/Clash-RuleSet-Classical/Global-Services/AmazonPrimeVideo.yaml",
      "interval": 21600
    },
    "Bahamut": {
      "type": "http",
      "behavior": "classical",
      "path": "./providers/rule/Bahamut.yaml",
      "url": "https://douyin.sslinks.co.in/LM-Firefly/Rules/master/Clash-RuleSet-Classical/Global-Services/Bahamut.yaml",
      "interval": 21600
    },
    "Bilibili": {
      "type": "http",
      "behavior": "classical",
      "path": "./providers/rule/BiliBiliHMT.yaml",
      "url": "https://douyin.sslinks.co.in/LM-Firefly/Rules/master/Clash-RuleSet-Classical/Global-Services/BiliBiliHMT.yaml",
      "interval": 21600
    },
    "TikTok": {
      "type": "http",
      "behavior": "classical",
      "path": "./providers/rule/TikTok.yaml",
      "url": "https://douyin.sslinks.co.in/LM-Firefly/Rules/master/Clash-RuleSet-Classical/Global-Services/TikTok.yaml",
      "interval": 21600
    },
    "GlobalMedia": {
      "type": "http",
      "behavior": "classical",
      "path": "./providers/rule/GlobalMedia.yaml",
      "url": "https://douyin.sslinks.co.in/LM-Firefly/Rules/master/Clash-RuleSet-Classical/GlobalMedia.yaml",
      "interval": 21600
    },
    "OpenAI": {
      "type": "http",
      "behavior": "classical",
      "path": "./providers/rule/OpenAI.yaml",
      "url": "https://douyin.sslinks.co.in/LM-Firefly/Rules/master/Clash-RuleSet-Classical/PROXY/OpenAI.yaml",
      "interval": 21600
    },
    "Claude": {
      "type": "http",
      "behavior": "classical",
      "path": "./providers/rule/Claude.yaml",
      "url": "https://douyin.sslinks.co.in/ACL4SSR/ACL4SSR/master/Clash/Providers/Ruleset/Claude.yaml",
      "interval": 21600
    },
    "Telegram": {
      "type": "http",
      "behavior": "classical",
      "path": "./providers/rule/Telegram.yaml",
      "url": "https://douyin.sslinks.co.in/LM-Firefly/Rules/master/Clash-RuleSet-Classical/PROXY/Telegram.yaml",
      "interval": 21600
    },
    "Google": {
      "type": "http",
      "behavior": "classical",
      "path": "./providers/rule/Google.yaml",
      "url": "https://douyin.sslinks.co.in/LM-Firefly/Rules/master/Clash-RuleSet-Classical/PROXY/Google.yaml",
      "interval": 21600
    },
    "SteamCN": {
      "type": "http",
      "behavior": "classical",
      "path": "./providers/rule/Games/SteamCN.yaml",
      "url": "https://douyin.sslinks.co.in/ACL4SSR/ACL4SSR/master/Clash/Providers/Ruleset/SteamCN.yaml",
      "interval": 21600
    },
    "Steam": {
      "type": "http",
      "behavior": "classical",
      "path": "./providers/rule/Games/Steam.yaml",
      "url": "https://douyin.sslinks.co.in/LM-Firefly/Rules/master/Clash-RuleSet-Classical/Game/Steam.yaml",
      "interval": 21600
    },
    "Blizzard": {
      "type": "http",
      "behavior": "classical",
      "path": "./providers/rule/Games/Blizzard.yaml",
      "url": "https://douyin.sslinks.co.in/LM-Firefly/Rules/master/Clash-RuleSet-Classical/Game/Blizzard.yaml",
      "interval": 21600
    },
    "EA": {
      "type": "http",
      "behavior": "classical",
      "path": "./providers/rule/Games/EA.yaml",
      "url": "https://douyin.sslinks.co.in/LM-Firefly/Rules/master/Clash-RuleSet-Classical/Game/EA.yaml",
      "interval": 21600
    },
    "Epicgames": {
      "type": "http",
      "behavior": "classical",
      "path": "./providers/rule/Games/Epicgames.yaml",
      "url": "https://douyin.sslinks.co.in/LM-Firefly/Rules/master/Clash-RuleSet-Classical/Game/Epicgames.yaml",
      "interval": 21600
    },
    "Garena": {
      "type": "http",
      "behavior": "classical",
      "path": "./providers/rule/Games/Garena.yaml",
      "url": "https://douyin.sslinks.co.in/LM-Firefly/Rules/master/Clash-RuleSet-Classical/Game/Garena.yaml",
      "interval": 21600
    },
    "Gog": {
      "type": "http",
      "behavior": "classical",
      "path": "./providers/rule/Games/Gog.yaml",
      "url": "https://douyin.sslinks.co.in/LM-Firefly/Rules/master/Clash-RuleSet-Classical/Game/Gog.yaml",
      "interval": 21600
    },
    "HoYoverse": {
      "type": "http",
      "behavior": "classical",
      "path": "./providers/rule/Games/HoYoverse.yaml",
      "url": "https://douyin.sslinks.co.in/LM-Firefly/Rules/master/Clash-RuleSet-Classical/Game/HoYoverse.yaml",
      "interval": 21600
    },
    "Nintendo": {
      "type": "http",
      "behavior": "classical",
      "path": "./providers/rule/Games/Nintendo.yaml",
      "url": "https://douyin.sslinks.co.in/LM-Firefly/Rules/master/Clash-RuleSet-Classical/Game/Nintendo.yaml",
      "interval": 21600
    },
    "OP": {
      "type": "http",
      "behavior": "classical",
      "path": "./providers/rule/Games/OP.yaml",
      "url": "https://douyin.sslinks.co.in/LM-Firefly/Rules/master/Clash-RuleSet-Classical/Game/OP.yaml",
      "interval": 21600
    },
    "PlayStation": {
      "type": "http",
      "behavior": "classical",
      "path": "./providers/rule/Games/PlayStation.yaml",
      "url": "https://douyin.sslinks.co.in/LM-Firefly/Rules/master/Clash-RuleSet-Classical/Game/PlayStation.yaml",
      "interval": 21600
    },
    "Riot": {
      "type": "http",
      "behavior": "classical",
      "path": "./providers/rule/Games/Riot.yaml",
      "url": "https://douyin.sslinks.co.in/LM-Firefly/Rules/master/Clash-RuleSet-Classical/Game/Riot.yaml",
      "interval": 21600
    },
    "Rockstar": {
      "type": "http",
      "behavior": "classical",
      "path": "./providers/rule/Games/Rockstar.yaml",
      "url": "https://douyin.sslinks.co.in/LM-Firefly/Rules/master/Clash-RuleSet-Classical/Game/Rockstar.yaml",
      "interval": 21600
    },
    "Xbox": {
      "type": "http",
      "behavior": "classical",
      "path": "./providers/rule/Games/Xbox.yaml",
      "url": "https://douyin.sslinks.co.in/LM-Firefly/Rules/master/Clash-RuleSet-Classical/Game/Xbox.yaml",
      "interval": 21600
    },
    "Microsoft": {
      "type": "http",
      "behavior": "classical",
      "path": "./providers/rule/Microsoft.yaml",
      "url": "https://douyin.sslinks.co.in/LM-Firefly/Rules/master/Clash-RuleSet-Classical/Microsoft.yaml",
      "interval": 21600
    },
    "Apple": {
      "type": "http",
      "behavior": "classical",
      "path": "./providers/rule/Apple.yaml",
      "url": "https://douyin.sslinks.co.in/ACL4SSR/ACL4SSR/master/Clash/Providers/Ruleset/Apple.yaml",
      "interval": 21600
    },
    "AppleFirmware": {
      "type": "http",
      "behavior": "classical",
      "path": "./providers/rule/AppleFirmware.yaml",
      "url": "https://douyin.sslinks.co.in/LM-Firefly/Rules/master/Clash-RuleSet-Classical/Apple/AppleFirmware.yaml",
      "interval": 21600
    },
    "AppleDev": {
      "type": "http",
      "behavior": "classical",
      "path": "./providers/rule/AppleDev.yaml",
      "url": "https://douyin.sslinks.co.in/LM-Firefly/Rules/master/Clash-RuleSet-Classical/Apple/AppleDev.yaml",
      "interval": 21600
    },
    "AppleHardware": {
      "type": "http",
      "behavior": "classical",
      "path": "./providers/rule/AppleHardware.yaml",
      "url": "https://douyin.sslinks.co.in/LM-Firefly/Rules/master/Clash-RuleSet-Classical/Apple/AppleHardware.yaml",
      "interval": 21600
    },
    "AppleMedia": {
      "type": "http",
      "behavior": "classical",
      "path": "./providers/rule/AppleMedia.yaml",
      "url": "https://douyin.sslinks.co.in/LM-Firefly/Rules/master/Clash-RuleSet-Classical/Apple/AppleMedia.yaml",
      "interval": 21600
    },
    "PROXY": {
      "type": "http",
      "behavior": "classical",
      "path": "./providers/rule/Proxy.yaml",
      "url": "https://douyin.sslinks.co.in/LM-Firefly/Rules/master/Clash-RuleSet-Classical/PROXY.yaml",
      "interval": 21600
    },
    "ProxyGFWlist": {
      "type": "http",
      "behavior": "classical",
      "path": "./providers/rule/ProxyGFWlist.yaml",
      "url": "https://douyin.sslinks.co.in/ACL4SSR/ACL4SSR/master/Clash/Providers/ProxyGFWlist.yaml",
      "interval": 21600
    },
    "Domestic": {
      "type": "http",
      "behavior": "classical",
      "path": "./providers/rule/Domestic.yaml",
      "url": "https://douyin.sslinks.co.in/LM-Firefly/Rules/master/Clash-RuleSet-Classical/Domestic.yaml",
      "interval": 21600
    },
    "CN-IP-ipcidr": {
      "type": "http",
      "behavior": "ipcidr",
      "path": "./providers/rule/CN-IP-ipcidr.yaml",
      "url": "https://douyin.sslinks.co.in/LM-Firefly/Rules/master/Clash-RuleSet-Classical/CN-IP-ipcidr.yaml",
      "interval": 21600
    }
  },
  "rules": [
    "DOMAIN,sub.sslinks.co.in,DIRECT",
    "RULE-SET,Local-LAN,DIRECT",
    "DOMAIN-SUFFIX,v.smtcdns.net,DIRECT",
    "DOMAIN-SUFFIX,snssdk.com,DIRECT",
    "DOMAIN-SUFFIX,playstation.net,DIRECT",
    "DOMAIN-SUFFIX,cnlang.org,DIRECT",
    "DOMAIN-SUFFIX,atlassian.com,DIRECT",
    "DOMAIN-SUFFIX,cnki.net,DIRECT",
    "DOMAIN-SUFFIX,download.parallels.com,DIRECT",
    "DOMAIN-SUFFIX,services.googleapis.cn,全球代理",
    "DOMAIN-SUFFIX,push.apple.com,手动选择",
    "IP-CIDR,17.249.0.0/16,手动选择,no-resolve",
    "IP-CIDR,17.252.0.0/16,手动选择,no-resolve",
    "IP-CIDR,17.57.144.0/22,手动选择,no-resolve",
    "IP-CIDR,17.188.128.0/18,手动选择,no-resolve",
    "IP-CIDR,17.188.20.0/23,手动选择,no-resolve",
    "IP-CIDR6,2403:300::/32,手动选择,no-resolve",
    "IP-CIDR6,2620:149::/32,手动选择,no-resolve",
    "IP-CIDR6,2a01:b740::/32,手动选择,no-resolve",
    "RULE-SET,OpenAI,Ai+",
    "RULE-SET,Claude,Ai+",
    "DOMAIN-SUFFIX,poe.com,Ai+",
    "DOMAIN-SUFFIX,perplexity.ai,Ai+",
    "DOMAIN-SUFFIX,jetbrains.ai,Ai+",
    "RULE-SET,YouTube,YouTube",
    "RULE-SET,Netflix,Netflix",
    "RULE-SET,Disney,Disney+",
    "RULE-SET,HBO,HBO",
    "DOMAIN-SUFFIX,discomax.com,HBO",
    "DOMAIN-SUFFIX,brightline.tv,HBO",
    "RULE-SET,PrimeVideo,PrimeVideo",
    "RULE-SET,Bahamut,Bahamut",
    "RULE-SET,Bilibili,Bilibili",
    "RULE-SET,Telegram,Telegram",
    "RULE-SET,Google,Google",
    "RULE-SET,SteamCN,DIRECT",
    "DOMAIN-SUFFIX,cm.steampowered.com,DIRECT",
    "DOMAIN-SUFFIX,steamserver.net,DIRECT",
    "DOMAIN-SUFFIX,steamcontent.com,DIRECT",
    "RULE-SET,Steam,游戏平台+",
    "RULE-SET,Blizzard,游戏平台+",
    "RULE-SET,EA,游戏平台+",
    "RULE-SET,Epicgames,游戏平台+",
    "RULE-SET,Garena,游戏平台+",
    "RULE-SET,Gog,游戏平台+",
    "RULE-SET,HoYoverse,游戏平台+",
    "RULE-SET,Nintendo,游戏平台+",
    "RULE-SET,OP,游戏平台+",
    "RULE-SET,PlayStation,游戏平台+",
    "RULE-SET,Riot,游戏平台+",
    "RULE-SET,Rockstar,游戏平台+",
    "RULE-SET,Xbox,游戏平台+",
    "RULE-SET,Microsoft,Microsoft",
    "RULE-SET,AppleFirmware,Apple",
    "RULE-SET,AppleDev,Apple",
    "RULE-SET,AppleHardware,Apple",
    "RULE-SET,AppleMedia,Apple",
    "RULE-SET,Apple,Apple",
    "RULE-SET,TikTok,全球代理",
    "RULE-SET,GlobalMedia,全球代理",
    "RULE-SET,PROXY,全球代理",
    "RULE-SET,ProxyGFWlist,全球代理",
    "RULE-SET,Domestic,DIRECT",
    "RULE-SET,CN-IP-ipcidr,DIRECT",
    "GEOIP,LAN,DIRECT",
    "GEOIP,CN,DIRECT",
    "MATCH,漏网之鱼"
  ]
};

export const BUILTIN_TEMPLATES = [
  { id: "mihomo-basic", name: "Mihomo Basic", target: "mihomo", config: MIHOMO_BASIC_TEMPLATE },
  { id: "acl4ssr-mihomo", name: "ACL4SSR Mihomo", target: "mihomo", config: ACL4SSR_TEMPLATE },
  { id: "acl4ssr-mihomo-no-emoji", name: "ACL4SSR Mihomo 无 Emoji", target: "mihomo", config: ACL4SSR_NO_EMOJI_TEMPLATE },
  { id: "loyalsoldier-whitelist", name: "Loyalsoldier 白名单", target: "mihomo", config: LOYALSOLDIER_WHITELIST_TEMPLATE },
  { id: "loyalsoldier-blacklist", name: "Loyalsoldier 黑名单", target: "mihomo", config: LOYALSOLDIER_BLACKLIST_TEMPLATE },
  { id: "ai-streaming-mihomo", name: "AI + Streaming", target: "mihomo", config: AI_STREAMING_TEMPLATE },
  { id: "daily-mihomo", name: "Daily", target: "mihomo", config: DAILY_TEMPLATE },
] satisfies Array<Pick<TemplateRecord, "id" | "name" | "target" | "config">>;

export const BUILTIN_TEMPLATE_IDS = new Set(BUILTIN_TEMPLATES.map((template) => template.id));
export const DEFAULT_TEMPLATE_CONFIG = ACL4SSR_TEMPLATE;
