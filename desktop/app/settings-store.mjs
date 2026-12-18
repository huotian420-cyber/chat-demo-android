// 桌面端设置持久化：所有键写到 userData/settings.json，API Key 用系统安全存储加密。
// 渲染进程的 localStorage 仍然保留一份镜像；这一层保证即使 localStorage 被清掉或校验失败，
// 用户填过的设置（尤其是 API Key / 中转地址）下次打开还在。

import fs from 'node:fs'
import path from 'node:path'
import { app, safeStorage } from 'electron'

const SECRET_KEYS = new Set(['chat-demo:api-key'])

let filePath = null
let cache = null

function ensureFile() {
  if (filePath === null) {
    filePath = path.join(app.getPath('userData'), 'settings.json')
  }
  return filePath
}

function load() {
  if (cache !== null) {
    return cache
  }
  cache = {}
  try {
    const parsed = JSON.parse(fs.readFileSync(ensureFile(), 'utf8'))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      cache = parsed
    }
  } catch {
    // 文件不存在或损坏：从空设置开始
  }
  return cache
}

function persist() {
  try {
    fs.mkdirSync(path.dirname(ensureFile()), { recursive: true })
    fs.writeFileSync(ensureFile(), JSON.stringify(cache, null, 2), 'utf8')
  } catch {
    // 写入失败不阻断使用
  }
}

function decode(key, value) {
  if (value && typeof value === 'object' && typeof value.enc === 'string') {
    try {
      return safeStorage.decryptString(Buffer.from(value.enc, 'base64'))
    } catch {
      return null
    }
  }
  return typeof value === 'string' ? value : null
}

export function createSettingsStore() {
  ensureFile()
  return {
    getAll() {
      const out = {}
      for (const [key, value] of Object.entries(load())) {
        const decoded = decode(key, value)
        if (decoded !== null) {
          out[key] = decoded
        }
      }
      return out
    },
    set(key, value) {
      if (typeof key !== 'string' || key.length === 0) {
        return false
      }
      const data = load()
      if (value === null || value === undefined) {
        delete data[key]
      } else if (SECRET_KEYS.has(key) && safeStorage.isEncryptionAvailable()) {
        data[key] = { enc: safeStorage.encryptString(String(value)).toString('base64') }
      } else {
        data[key] = String(value)
      }
      persist()
      return true
    },
  }
}
