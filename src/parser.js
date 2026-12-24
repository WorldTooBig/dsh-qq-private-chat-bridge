/**
 * Windows QQ (NTQQ / Chromium accessibility tree) parser.
 *
 * The caller must establish that the top conversation title is the desired
 * peer before this module inspects any message rows. A wrong conversation
 * therefore returns before any bubble text is extracted.
 */

const TIME_TEXT = /^\d{1,2}:\d{2}$/

function decodeQuoted (line, quoteIndex) {
  let escaped = false
  for (let i = quoteIndex + 1; i < line.length; i++) {
    const ch = line[i]
    if (escaped) { escaped = false; continue }
    if (ch === '\\') { escaped = true; continue }
    if (ch === '"') {
      const raw = line.slice(quoteIndex, i + 1)
      try { return { value: JSON.parse(raw), end: i + 1 } } catch { return { value: raw.slice(1, -1), end: i + 1 } }
    }
  }
  return { value: '', end: line.length }
}

function parseNodeLine (line) {
  const match = /^(\s*)- \[([^\]]+)\] ([^\s]+)(.*)$/.exec(line)
  if (!match) return undefined
  const rest = match[4]
  const node = {
    id: match[2],
    role: match[3],
    name: '',
    value: undefined,
    automationId: undefined,
    patterns: [],
    bounds: undefined,
    children: [],
    parent: undefined
  }
  // The accessible name is a quoted token whose preceding non-space character
  // is not '=' (quoted attribute values and the post-'=' value are ignored).
  for (const quote of rest.matchAll(/"(?:\\.|[^"\\])*"/g)) {
    let previous = quote.index - 1
    while (previous >= 0 && /\s/.test(rest[previous])) previous--
    if (previous >= 0 && rest[previous] === '=') continue
    const parsed = decodeQuoted(rest, quote.index)
    node.name = typeof parsed.value === 'string' ? parsed.value : ''
    break
  }
  const boundsMatch = /bounds=\[(-?\d+),(-?\d+),(\d+),(\d+)\]/.exec(rest)
  if (boundsMatch) {
    node.bounds = {
      x: Number(boundsMatch[1]), y: Number(boundsMatch[2]),
      width: Number(boundsMatch[3]), height: Number(boundsMatch[4])
    }
  }
  const automationMatch = /automationId=(?:"((?:\\.|[^"\\])*)"|([^\s]+))/.exec(rest)
  if (automationMatch) {
    if (automationMatch[1] !== undefined) {
      const parsed = decodeQuoted(`"${automationMatch[1]}"`, 0)
      node.automationId = typeof parsed.value === 'string' ? parsed.value : ''
    } else node.automationId = automationMatch[2]
  }
  const patternsMatch = /patterns=\[([^\]]*)\]/.exec(rest)
  if (patternsMatch) {
    for (const item of patternsMatch[1].matchAll(/"((?:\\.|[^"\\])*)"/g)) {
      const parsed = decodeQuoted(`"${item[1]}"`, 0)
      if (typeof parsed.value === 'string') node.patterns.push(parsed.value)
    }
  }
  // A value follows the first ` = "..."` token in the line.
  const valueMatch = / = ("(?:\\.|[^"\\])*")/.exec(rest)
  if (valueMatch) {
    const parsed = decodeQuoted(valueMatch[1], 0)
    if (typeof parsed.value === 'string') node.value = parsed.value
  }
  return node
}

/**
 * Parse the indented tree representation returned by the native getState RPC.
 * Lines that are not tree nodes are ignored; a tree without a valid root is
 * reported as unavailable rather than guessed at.
 */
export function parseTree (text) {
  if (typeof text !== 'string' || text.length === 0) return undefined
  const roots = []
  const stack = []
  for (const line of text.split(/\r?\n/)) {
    if (line.trim().length === 0) continue
    const parsed = parseNodeLine(line)
    if (!parsed) continue
    const indent = /^\s*/.exec(line)[0].length
    while (stack.length > 0 && stack[stack.length - 1].indent >= indent) stack.pop()
    const node = parsed
    node.indent = indent
    if (stack.length === 0) roots.push(node)
    else {
      const parent = stack[stack.length - 1].node
      node.parent = parent
      parent.children.push(node)
    }
    stack.push({ indent, node })
  }
  if (roots.length === 0) return undefined
  return roots[0]
}

export function walk (node, visit) {
  if (!node) return
  visit(node)
  for (const child of node.children ?? []) walk(child, visit)
}

export function findAll (root, predicate) {
  const result = []
  walk(root, node => { if (predicate(node)) result.push(node) })
  return result
}

function isWithin (node, bounds) {
  if (!node?.bounds || !bounds) return false
  const b = node.bounds
  return b.x >= bounds.x - 4 && b.y >= bounds.y - 4 &&
    b.x + b.width <= bounds.x + bounds.width + 4 &&
    b.y + b.height <= bounds.y + bounds.height + 4
}

function textOf (node) {
  if (node.role !== 'Text' && node.role !== 'Edit') return ''
  return typeof node.value === 'string' ? node.value : (typeof node.name === 'string' ? node.name : '')
}

function nonTextPlaceholder (nodes) {
  const labels = nodes
    .filter(node => node.role === 'Image' && node.bounds &&
      Math.max(node.bounds.width, node.bounds.height) >= 64)
    .map(node => typeof node.name === 'string' ? node.name : '')
  if (labels.some(label => /表情|emoji|sticker/i.test(label))) return '[表情]'
  if (labels.some(label => /图片|image|photo/i.test(label))) return '[图片]'
  const allLabels = nodes.map(node => typeof node.name === 'string' ? node.name : '').join('|')
  if (/语音|voice|audio/i.test(allLabels)) return '[语音]'
  if (/视频|video/i.test(allLabels)) return '[视频]'
  if (/文件|file/i.test(allLabels)) return '[文件]'
  return '[非文本消息]'
}

function classifyRow (row, listBounds, selfNames) {
  const nodes = []
  walk(row, node => { if (node !== row) nodes.push(node) })
  const textNodes = nodes.filter(node => {
    const value = textOf(node)
    if (!value || value === '\uFFFC') return false
    if (TIME_TEXT.test(value) && node.bounds && node.bounds.height <= 16) return false
    return true
  })
  const text = textNodes.map(textOf).join('\n').trim()

  const isAvatarShape = node => {
    const b = node.bounds
    if (!b || b.width < 20 || b.width > 56 || b.height < 20 || b.height > 56) return false
    const ratio = b.width / b.height
    if (ratio < 0.7 || ratio > 1.43) return false
    return !nodes.some(other => other !== node && isWithin(other, b) && other.role === 'Text')
  }
  const avatars = nodes.filter(node =>
    ['Group', 'Button', 'Image'].includes(node.role) && isAvatarShape(node))
  const selfSet = new Set(selfNames)
  const selfNamed = nodes.some(node => node.role !== 'Text' && selfSet.has(node.name) && node.bounds && isAvatarShape(node))
  const left = []
  const right = []
  for (const node of avatars) {
    const b = node.bounds
    const leftLimit = listBounds.x + listBounds.width * 0.18
    const rightLimit = listBounds.x + listBounds.width * 0.82
    if (b.x >= listBounds.x - 2 && b.x + b.width <= leftLimit) left.push(node)
    else if (b.x >= rightLimit && b.x + b.width <= listBounds.x + listBounds.width + 2) right.push(node)
  }
  let direction
  if (selfNamed || (right.length > 0 && left.length === 0)) direction = 'out'
  else if (left.length > 0 && right.length === 0) direction = 'in'
  else return undefined
  // Text and image/sticker/voice/file messages share the same row/avatar
  // geometry. A row with a classified avatar but no readable text is still a
  // real message; represent only its kind as a placeholder and let B inspect
  // the QQ window itself for the actual content.
  return { direction, text: text || nonTextPlaceholder(nodes) }
}

function loginPageHint (root) {
  let hinted = false
  walk(root, node => {
    if (hinted) return
    const label = `${node.name ?? ''}\n${typeof node.value === 'string' ? node.value : ''}`
    if (/扫码登录|密码登录|账号登录|二维码登录|使用手机\s*QQ\s*扫码|登录遇到问题/.test(label)) hinted = true
  })
  return hinted
}

/**
 * Validate the selected conversation first, then extract message rows in tree
 * order. Messages use only direction and text; geometry is not exposed.
 *
 * @returns {{state: 'ok'|'conversation_not_open'|'wrong_conversation'|'login_page'|'incomplete_tree',
 *   header?: {name: string, nodeId: string}, observedTitle?: string,
 *   messages?: Array<{direction: 'in'|'out', text: string, nodeId: string}>}}
 */
export function extractConversation (treeText, { peerName, selfNames }) {
  const root = parseTree(treeText)
  if (!root) return { state: 'incomplete_tree' }
  const messageLists = findAll(root, node => node.name === '消息列表' && node.bounds)
  const list = messageLists[0]
  if (!list) {
    if (loginPageHint(root)) return { state: 'login_page' }
    return { state: 'conversation_not_open' }
  }
  const lb = list.bounds
  const headerButtons = findAll(root, node =>
    node.role === 'Button' && node.bounds && node.bounds.y < lb.y + 8 &&
    node.bounds.x >= lb.x - 4 && node.bounds.x + node.bounds.width <= lb.x + lb.width + 4 &&
    node.bounds.y >= lb.y - 100 && typeof node.name === 'string' && node.name.length > 0)
  const header = headerButtons.find(node => node.name.trim() === peerName)
  if (!header) {
    const observed = headerButtons
      .slice()
      .sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y)[0]?.name
    return { state: 'wrong_conversation', observedTitle: observed ? observed.slice(0, 80) : undefined }
  }

  let container = findAll(list, node => node.automationId === 'ml-root')[0] ?? list
  let rows = container.children.filter(child =>
    child.bounds && child.bounds.height >= 16 && child.role === 'Group')
  if (rows.length === 0) {
    // Some builds insert a single wrapper between the list and the rows.
    const nested = findAll(container, node =>
      node !== container && node.bounds && node.bounds.width >= lb.width - 80 && node.bounds.height >= 40)
    for (const candidate of nested) {
      const children = candidate.children.filter(child => child.bounds && child.bounds.height >= 16 && child.role === 'Group')
      if (children.length > 0) { container = candidate; rows = children; break }
    }
  }

  const messages = []
  for (const row of rows) {
    const classified = classifyRow(row, lb, selfNames)
    if (!classified) continue
    messages.push({ ...classified, nodeId: row.id })
  }
  return { state: 'ok', header: { name: header.name, nodeId: header.id }, messages }
}

/**
 * Look for the configured peer's row in the QQ conversation list and report
 * whether that row currently carries an unread indicator. This reads only the
 * list item and never returns chat text or a preview.
 */
export function extractConversationUnread (treeText, { peerName }) {
  const root = parseTree(treeText)
  if (!root) return { state: 'incomplete_tree' }
  const list = findAll(root, node => node.name === '会话列表' && node.bounds)[0]
  if (!list) return { state: 'conversation_list_not_visible' }
  const wanted = String(peerName ?? '').trim()
  const nameNodes = findAll(list, node => node.role === 'Text' && textOf(node).trim() === wanted && wanted.length > 0)
  if (nameNodes.length === 0) return { state: 'peer_not_in_conversation_list' }
  let unread = false
  for (const nameNode of nameNodes) {
    let row = nameNode
    while (row.parent && row.parent !== list) row = row.parent
    if (row === list) continue
    if (findAll(row, node => (node.role === 'Group' || node.role === 'Button') &&
      typeof node.name === 'string' && /^\s*(?:\d+\+?\s*)?(?:条)?\s*未读\s*$/.test(node.name)).length > 0) {
      unread = true
      break
    }
  }
  return { state: 'ok', unread }
}
