/**
 * Copy and sample data for the v3 landing page at `/`.
 *
 * This is a standalone A/B candidate: keep it out of the shared locale bundle
 * so it can be iterated or removed without touching the product UI copy.
 */
export const nl3 = {
  nav: {
    links: [
      { href: "#problem", label: "为什么" },
      { href: "#how", label: "怎么评" },
      { href: "#results", label: "结果" },
      { href: "#trust", label: "可信" },
      { href: "#dev", label: "开源" },
      { href: "#faq", label: "常见问题" },
    ],
    cta: "登录",
  },
  hero: {
    eyebrow: "开源 · 搜索与检索质量评测",
    titleLines: ["搜索改版，", "上线前就知道", "变好还是变差"],
    sub: "QueryJudge 让 AI 评分员做大部分判分，只把拿不准的样本交给人。一轮评测几小时跑完，指标可对比、可追溯、可复现。",
    ctaAdmin: "免注册体验完整评测",
    ctaRater: "以标注员视角体验",
    ctaLogin: "登录",
    ctaConsole: "进入控制台",
    ctaSetup: "前往初始化",
    secondary: "看一轮评测怎么跑",
    github: "GitHub",
    hint: "无需注册，一键进入真实环境 · 演示数据每日重置",
    proofNote: "示例数据 · 耳机类目第 2 轮",
  },
  facts: [
    { value: "4 种", label: "人机分工", note: "从全自动到双人双盲" },
    { value: "4 道", label: "质量闸门", note: "校准、监测、仲裁、抽检" },
    { value: "0 人工", label: "常规判分无需人工", note: "分歧与抽检才转人工" },
    { value: "AGPL-3.0", label: "开源可自托管", note: "Docker 或 Cloudflare" },
  ],
  factsNote: "以上为产品能力，不是客户数据。",
  problem: {
    title: ["搜索质量，", "不该靠体感", "和一次大型人工评测"],
    note: "团队常见的三种困境，QueryJudge 逐一对应解决。",
    rows: [
      {
        pain: "改版效果说不清",
        painDesc: "上线前只有抽查和体感，A/B 周期长，转化波动很难归因到相关性。",
        fix: "每次改动跑同一套题",
        fixDesc: "固定查询集 + 多轮对比，NDCG、Precision、MRR 的变化精确到关键词。",
      },
      {
        pain: "人工评测又贵又慢",
        painDesc: "一轮要数周和标注预算，只有大版本才评，小改动只能裸奔。",
        fix: "AI 先判，人只看难题",
        fixDesc: "默认 AI 级联：低置信、重点类目和抽检样本才转人工；未变化的样本直接复用。",
      },
      {
        pain: "AI 评分不敢信",
        painDesc: "各自写脚本调大模型，口径不一、不可复现，结果很难拿去汇报。",
        fix: "先考试，再上岗，全程抽检",
        fixDesc: "AI 评分员必须先通过标准题校准；任务中持续混入标准题，并按比例由人工复核。",
      },
    ],
  },
  how: {
    title: "三步完成一轮评测",
    note: "接入搜索源、新建轮次、处理复核，报告自动生成。每一步都能看到当前状态。",
    steps: [
      {
        key: "connect",
        title: "接入搜索源",
        desc: "REST 连接器，或 Elasticsearch / Solr 模板，固定查询集。",
      },
      {
        key: "run",
        title: "新建评测轮次",
        desc: "选择人机分工模式，默认 AI 级联，标准题校准先行。",
      },
      {
        key: "review",
        title: "处理复核，查看报告",
        desc: "运行台只列出需要人判断的样本，指标与对比自动汇总。",
      },
    ],
    sample: "示例界面 · 示例数据",
  },
  results: {
    title: ["一页看清，", "这次改动带来了什么"],
    note: "总体指标、关键词级变化、轮次间对比，每个数字都能下钻到判分明细与 AI 理由。",
  },
  trust: {
    title: ["为什么 AI 评分", "是可信的"],
    note: "我们不要求你相信 AI，而是让每一步都可以被检验。",
    gates: [
      {
        name: "校准门禁",
        plain: "AI 先考试",
        desc: "AI 评分员先做一套有标准答案的题，达标才允许上岗，不达标不进入评测。",
      },
      {
        name: "持续监测",
        plain: "上岗后随堂测验",
        desc: "任务过程中随机混入标准题，持续监测 AI 与人工评测员的判分是否漂移。",
      },
      {
        name: "双盲与仲裁",
        plain: "分歧交给第三方",
        desc: "A/B 匿名随机排序，仲裁员看不到判分来源，避免偏见。",
      },
      {
        name: "审计抽样",
        plain: "人工回头检查",
        desc: "按比例人工抽检 AI 已判样本，持续验证 AI 的真实准确率。",
      },
    ],
    summary: "4 道闸门 → 一份可追溯的报告",
  },
  modes: {
    title: ["按场景选择", "人与 AI 的分工"],
    note: "默认 AI 级联；需要更高把握时，再叠加人工。",
    rows: [
      {
        need: "日常回归，要又快又省",
        mode: "AI 级联",
        tag: "默认",
        human: "仅疑难分歧",
        desc: "主力模型全量判分，低置信样本复评，按比例抽检。",
        aiShare: 100,
      },
      {
        need: "重要版本上线前验证",
        mode: "AI 双评",
        human: "仅分歧仲裁",
        desc: "两个模型各判一票，分歧进入人工盲仲裁。",
        aiShare: 100,
      },
      {
        need: "新类目，AI 还没被验证",
        mode: "AI + 人",
        human: "每条 1 票",
        desc: "AI 与人工各一票，用人工独立判分校验 AI。",
        aiShare: 50,
      },
      {
        need: "建立标准基线",
        mode: "双人评",
        human: "每条 2 票",
        desc: "双人双盲，专家仲裁，产出可信的标准答案。",
        aiShare: 0,
      },
    ],
    foot: "所有模式的分歧都会进入人工盲仲裁。",
  },
  compare: {
    title: "和现有做法相比",
    note: "不是多一个工具，而是把“评什么、谁来判、结果可不可信”放进同一条链路。",
    cols: ["自己写 AI 评分脚本", "外包人工标注", "QueryJudge"],
    rows: [
      { k: "单轮周期", v: ["小时级，口径不稳", "数周", "小时级，口径固定"] },
      { k: "成本", v: ["Token 成本不可控", "按条计费，较贵", "级联 + 增量复用，成本可控"] },
      { k: "结果可信度", v: ["难复现，难背书", "取决于标注质量", "校准、监测、仲裁、抽检"] },
      { k: "跨轮对比", v: ["自己搭", "人工整理", "内置，关键词级"] },
      { k: "数据归属", v: ["自有", "需外传", "可自托管，数据不出内网"] },
    ],
    conclusion: "同样的改动，QueryJudge 把一轮评测压到小时级，而且结果可追溯。",
  },
  dev: {
    title: ["嵌入研发流程，", "不是又一个孤岛"],
    note: "开放 API 与 MCP，让 CI 或外部 Agent 直接读取轮次结果；评测可以成为发布流程的一道门。",
    points: [
      "开放 API 与 MCP，CI 与外部 Agent 直接读取结果",
      "SQLite / PostgreSQL，自托管或 Cloudflare Workers",
      "AGPL-3.0 开源，另提供商业双许可",
    ],
    code: `docker build -t queryjudge .
docker run -d -p 3000:3000 \\
  -v queryjudge-data:/data \\
  -e CREDENTIAL_KEY=$(openssl rand -hex 32) \\
  queryjudge`,
    codeLabel: "快速开始 · 源码构建",
    chain: [
      { label: "运行环境", value: "Docker / Node 22" },
      { label: "数据", value: "SQLite / PostgreSQL" },
      { label: "边缘部署", value: "Cloudflare Workers" },
    ],
  },
  faq: {
    title: "常见问题",
    note: "没有找到答案？欢迎在 GitHub 提 issue，或直接看源码。",
    items: [
      {
        q: "AI 评分和人工比，准确吗？",
        a: "取决于你的场景，所以平台把它做成可度量的：AI 评分员要先通过标准题校准，任务中持续混入标准题并按比例人工抽检，准确率和与终判的一致率都会在报告里展示，而不是只给一个结论。",
      },
      {
        q: "我的数据会被发送到哪里？",
        a: "平台可以完全自托管，数据保存在你自己的 SQLite / PostgreSQL 中。调用哪个大模型由你配置，查询与结果只会发送给你选择的模型服务。",
      },
      {
        q: "支持哪些搜索引擎？",
        a: "支持 REST 连接器，以及 Elasticsearch、Solr 模板。也可以导入你自己的结果，用于推荐、检索增强（RAG）等场景的相关性评测。",
      },
      {
        q: "需要多少人工？",
        a: "默认的 AI 级联模式常规判分不需要人工，只有低置信、重点类目、抽检与分歧样本才会进入人工环节。你也可以按场景切换到 AI + 人或双人评。",
      },
      {
        q: "AGPL-3.0 对公司内部使用有影响吗？",
        a: "内部自托管使用通常不受限制；如果你要把它作为服务对外提供或修改后分发，需要遵循 AGPL 的开源要求。有此类需求可以联系我们获取商业许可。",
      },
      {
        q: "项目现在处于什么阶段？",
        a: "这是一个早期开源项目，核心评测链路已经可用。欢迎先用演示环境体验，也欢迎在 GitHub 上提需求或反馈问题。",
      },
    ],
  },
  finalCta: {
    title: ["用 30 秒，", "看完一轮完整评测"],
    note: "演示环境里有已经跑完的真实流程：从查询集、判分，到仲裁与对比报告。",
    noteSelfHosted: "从查询集、判分，到仲裁与对比报告，一轮完整评测可以在几小时内跑完。",
    admin: "以管理员视角体验",
    rater: "以标注员视角体验",
    github: "在 GitHub 查看源码",
  },
  footer: { license: "AGPL-3.0", reset: "演示数据每日 03:17 (UTC) 重置" },
} as const;
