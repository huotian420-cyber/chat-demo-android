/**
 * 联网搜索的「要不要搜 / 搜什么」判断。
 *
 * 之前的做法是「只要智能搜索开着，每条用户消息都拿去搜一遍」——角色扮演的长文本会被
 * 整段当成搜索词，搜不到想要的东西，还每轮都耗时。这里用保守的规则：
 * - 明确要求搜索/联网（"搜一下""查查""联网"）→ 搜
 * - 角色扮演/写作类文本 → 不搜（除非明确要求）
 * - 含时效性关键词（天气、新闻、价格、今天…）且是短问题 → 搜
 * - 其它 → 不搜，交给模型自己的知识
 */

import { provinces } from './location.js'

const EXPLICIT_SEARCH =
  /(?:帮我|请|麻烦|给我)?(?:搜索|搜一下|搜搜|搜一搜|查一下|查查|查一查|联网|上网查|百度一下|谷歌一下|google\s*一下)/i

const TIME_SENSITIVE =
  /天气|气温|下雨|降雨|雨雪|台风|空气质量|雾霾|预报|温度|新闻|最新|实时|今天|今日|明天|昨天|现在|目前|最近|本周|本月|今年|当前|价格|多少钱|股价|汇率|油价|金价|银价|比分|赛程|排名|榜单|版本|发布|更新|上映|票房|热搜|发生了什么|股票|基金|币价|加密货币|行情|weather|news|price|stock|exchange rate|score|latest|today|tomorrow/i

const ROLEPLAY =
  /角色扮演|扮演|剧情|故事|小说|续写|台词|旁白|世界观|设定|你是我|我们来演|开演|写一段|来一段|情景|对话里|role\s?play|roleplay/i

const WEATHER = /天气|气温|下雨|降雨|雨雪|台风|空气质量|雾霾|预报|温度|weather/i

const FILLER_LEAD =
  /^(?:请|麻烦|麻烦你)?(?:你)?(?:帮我|帮忙|给我)?\s*(?:搜索一下|搜索|搜一下|搜搜|搜一搜|查一下|查查|查一查|联网查一下|联网搜索|上网查一下|百度一下|谷歌一下)\s*[:：,，]?\s*/i

/** 当前用户消息值不值得联网搜索（保守规则，宁可不搜也不乱搜） */
export const needsWebSearch = (text: string): boolean => {
  const t = (text ?? '').trim()
  if (!t) {
    return false
  }
  if (EXPLICIT_SEARCH.test(t)) {
    return true
  }
  // 角色扮演/写作文本默认不搜，避免剧情被当搜索词（「今天」之类的时间词在剧情里很常见）
  if (ROLEPLAY.test(t)) {
    return false
  }
  // 超长正文（多半是粘贴的资料）不自动搜，除非用户明确说了搜
  if (t.length > 200) {
    return false
  }
  return TIME_SENSITIVE.test(t)
}

const dateLabel = (now: Date): string => {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

/** 查询里是否已经提到了某个具体地区（省/市/自治区名） */
const mentionsPlace = (query: string): boolean => {
  for (const province of provinces) {
    const short = province.name.replace(/(?:省|市|特别行政区|回族自治区|维吾尔自治区|壮族自治区|自治区)$/, '')
    if (short.length >= 2 && query.includes(short)) {
      return true
    }
    for (const city of province.cities) {
      const cityShort = city.name.replace(/(?:市|地区|自治州|盟)$/, '')
      if (cityShort.length >= 2 && query.includes(cityShort)) {
        return true
      }
    }
  }
  return false
}

/**
 * 从用户消息里提炼搜索词：
 * - 只取含时效关键词的那一句，避免把整段对话/角色扮演文本当搜索词
 * - 去掉「帮我搜一下」之类的前缀
 * - 问天气时用「城市 + 天气预报 + 日期」；没提城市才用设置里的位置
 * - 时效性问题带上当天日期，帮搜索引擎挑最新的结果
 */
export const buildSearchQuery = (
  text: string,
  locationLabel = '',
  now: Date = new Date()
): string => {
  const t = (text ?? '').replace(/\s+/g, ' ').trim()
  if (!t) {
    return ''
  }
  const sentences = t
    .split(/(?<=[。！？!?；;\n])/)
    .map((s) => s.trim())
    .filter(Boolean)
  let query = [...sentences].reverse().find((s) => TIME_SENSITIVE.test(s)) ?? t
  query = query.replace(FILLER_LEAD, '').trim()
  const date = dateLabel(now)
  if (WEATHER.test(query)) {
    if (!mentionsPlace(query) && locationLabel) {
      return `${locationLabel} 天气预报 ${date}`.trim()
    }
    return `${query.slice(0, 60)} ${date}`.trim()
  }
  if (query.length > 60) {
    query = query.slice(0, 60).trim()
  }
  if (/今天|今日|明天|昨天|现在|最新|实时|本周|本月|目前/.test(query)) {
    query = `${query} ${date}`
  }
  return query.trim()
}

/** 开启官方联网搜索时给模型的约束：别每条都搜、别在角色扮演里搜、搜的时候用简短查询 */
export const SEARCH_GUIDANCE = [
  '【联网搜索使用规则】',
  '- 只有用户明确要求联网/搜索，或问题确实依赖最新/实时信息（天气、新闻、价格、比分、版本发布等）时才调用 deepseek_web_search。',
  '- 角色扮演、续写剧情、闲聊、创作、解释概念、写代码等不依赖实时信息的场景，不要搜索，直接回答。',
  '- 需要搜索时只搜一次：用简短、聚焦的关键词（地名/人名/主题 + 时间），不要把整段对话或长文当搜索词。',
  '- 拿到结果后基于结果作答并标注引用，不要为了确认而反复搜索。',
].join('\n')
