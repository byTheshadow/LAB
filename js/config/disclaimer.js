/**
 * 免责声明文案（站内唯一数据源）。
 *
 * 为什么放在 JS 里而不是每次读 `免责声明.md`：
 * - 项目是零构建纯静态，运行时不解析 markdown；
 * - 站内要能精确控制排版（段落 / 列表 / 引用），而不是把原文整块当纯文本塞进去。
 *
 * 代价是「同一份内容两处存」——`免责声明.md` 是仓库里的对外文档，这里是站内展示。
 * `tests/disclaimer.test.mjs` 用关键句双向比对，防止两边走散：改一边必须改另一边。
 */

export const DISCLAIMER = {
  tool: '绘境实验室',
  author: 'shadow',
  updated: '2026-12-11',
  intro:
    '《绘境实验室》是一个个人开发的第三方辅助工具，主要用于辅助创作和素材整理。',
  nonAffiliation:
    '本工具与 Anlatan 公司（NovelAI）没有任何隶属、赞助或认可关系，是非官方的第三方工具。',

  sections: [
    {
      title: '一、工具功能说明',
      blocks: [
        { type: 'p', text: '本工具目前主要提供以下功能：' },
        {
          type: 'ul',
          items: [
            '生图辅助：协助用户将自己主动填写的 prompt 进行排队，并在前一次生成结束后，按用户设置的间隔逐步发送下一条请求；',
            '保存画师串：方便用户保存和管理自己常用的画师串，并且可以在生图队列中随机使用画师串进行组合；',
            '下载图片：下载自己生成的图片，支持打包下载和单张下载；',
            '解析画师串：帮助用户查看、整理画师串信息；',
            '清除图片元数据：协助用户移除图片中的部分元数据信息（仅限 PNG 的文本块 tEXt / zTXt / iTXt / eXIf，不改动像素）。',
          ],
        },
        {
          type: 'p',
          text: '本工具仅作为创作流程中的辅助工具使用，不替代任何官方服务，也不包含绕过认证、绕过用量限制、共享账户凭证或规避官方安全机制的功能。',
        },
      ],
    },
    {
      title: '二、规则依据与工具定位',
      blocks: [
        {
          type: 'p',
          text: 'NovelAI 服务条款第 9.1.6 条禁止的是无视服务限制、对服务造成过度负载的“机器人或自动化系统”，原文为：',
        },
        {
          type: 'quote',
          text: '"Unless expressively allowed and agreed, you may not use of botnets or automated systems in the Services that disrespect the limitations provided by our Service or otherwise place excessive strain on our Services."',
          source: 'NovelAI Terms of Service §9.1.6（保留了官方原文的措辞）',
        },
        {
          type: 'p',
          text: '与此同时，社区维护的 NovelAI API 指南在解释 ToS 第 5.3 条和第 9.1 条时，对“什么可以、什么不可以”给出了更具体的区分：',
        },
        {
          type: 'quote',
          text: '"Making a tool that lets you send a small batch of staggered requests: OK. Making a tool that generates every 5s and downloads every result: Not OK."',
          source: 'NovelAI Unofficial Knowledge Base · Using the API',
        },
        {
          type: 'p',
          text: '该指南同时强调，允许范围内的工具应当保留用户交互，请求应由用户发出，one request at a time，避免一次性对服务器造成过大负载。',
        },
        {
          type: 'p',
          text: '“绘境实验室”的生图辅助功能正是按照这一边界设计的：prompt 由用户本人主动填写并放入队列，每张图片生成结束后额外等待 2–5 秒再发送下一条，属于小批量、错峰、由用户发起的辅助排队，而不是设置后脱离用户交互、持续生成并下载结果的自动化系统。',
        },
        {
          type: 'p',
          text: '本工具不设计、不鼓励也不支持持续无人值守的自动化生成或批量刷取。',
        },
      ],
    },
    {
      title: '三、使用方式与合规提醒',
      blocks: [
        { type: 'p', text: '使用本工具时，请确保：' },
        {
          type: 'ul',
          items: [
            'prompt 由用户本人主动填写和发起，保留必要的人工参与；',
            '请求频率和数量保持在合理范围内，避免对服务造成过度负载；',
            '不将本工具用于持续无人值守的自动化生成、批量刷取、绕过限制或滥用服务；',
            '不通过本工具共享账户、提取或使用他人的私人凭证，或未经授权访问他人账户。',
          ],
        },
        { type: 'p', text: '是否合规由用户结合官方规则自行判断，并自行承担相应责任。' },
      ],
    },
  ],

  links: [
    { label: 'NovelAI 服务条款（§9.1.6 出处）', href: 'https://novelai.net/terms' },
    {
      label: 'NovelAI Unofficial Knowledge Base · Using the API',
      href: 'https://aedial.github.io/novelaiUKB/en/Using-the-API.html',
    },
  ],
};

/** 站内展示用的标题行：工具名 / 作者 / 最后更新。 */
export function disclaimerMeta() {
  return `${DISCLAIMER.tool} · 作者 ${DISCLAIMER.author} · 最后更新 ${DISCLAIMER.updated}`;
}
