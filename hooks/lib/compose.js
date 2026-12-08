'use strict'

function isComposeTool(name, service, compose, notCompose) {
  if (!/^mcp__/.test(name) || !service.test(name)) return false

  const op = name.split('__').pop()
  return compose.test(op) && !notCompose.test(op)
}

function fields(value, skipKey, key = '', out = []) {
  if (typeof value === 'string') out.push({ key, value })
  else if (Array.isArray(value)) value.forEach(v => fields(v, skipKey, key, out))
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) if (!skipKey.test(k)) fields(v, skipKey, k, out)
  }

  return out
}

module.exports = { isComposeTool, fields }
