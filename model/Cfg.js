import fs from 'node:fs'
import YAML from 'yaml'
import _ from 'lodash'

const _path = process.cwd().replace(/\\/g, '/')
const Path = `${_path}/plugins/myb-exchange-plugin`

export function toBool (value, fallback) {
  const text = String(value).trim().toLowerCase()
  if (text === '1' || text === 'true') return true
  if (text === '0' || text === 'false') return false
  return fallback
}

class Cfg {
  constructor () {
    this.config = {}
    this.defSet = {}
    this.configPath = `${Path}/config`
    this.defSetPath = `${Path}/config`
    this.dataPath = `${Path}/data`
  }

  init () {
    for (const dir of [this.configPath, this.dataPath]) {
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
    }
    const defFile = `${this.defSetPath}/config_default.yaml`
    const cfgFile = `${this.configPath}/config.yaml`
    if (!fs.existsSync(cfgFile) && fs.existsSync(defFile)) {
      fs.copyFileSync(defFile, cfgFile)
    }
  }

  getYaml (name, type = 'config') {
    const file = type === 'defSet'
      ? `${this.defSetPath}/config_default.yaml`
      : `${this.configPath}/${name}.yaml`
    const cacheKey = `${type}_${name}`
    if (this.config[cacheKey]) return this.config[cacheKey]
    try {
      const data = fs.readFileSync(file, 'utf8')
      this.config[cacheKey] = YAML.parse(data) || {}
      return this.config[cacheKey]
    } catch (e) {
      logger.error(`[兑换插件]读取配置 ${name}.yaml 失败: ${e.message}`)
      return {}
    }
  }

  setYaml (name, data, type = 'config') {
    const file = type === 'defSet'
      ? `${this.defSetPath}/config_default.yaml`
      : `${this.configPath}/${name}.yaml`
    const cacheKey = `${type}_${name}`
    try {
      this._writeAtomic(file, YAML.stringify(data))
      delete this.config[cacheKey]
    } catch (e) {
      logger.error(`[兑换插件]写入配置 ${name}.yaml 失败: ${e.message}`)
      throw e
    }
  }

  get (key, defVal = undefined) {
    const config = this.getYaml('config')
    return _.get(config, key, defVal)
  }

  set (key, value) {
    const config = this.getYaml('config')
    _.set(config, key, value)
    this.setYaml('config', config)
  }

  /**
   * 按点路径批量写入 config.yaml，尽量保留原文件注释与其它字段。
   * 供 Guoba 面板保存使用；写失败会抛出，由调用方返回错误。
   */
  setMany (fields = {}) {
    this.init()
    const file = `${this.configPath}/config.yaml`
    let doc
    try {
      const raw = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
      doc = raw ? YAML.parseDocument(raw) : new YAML.Document({})
    } catch {
      doc = new YAML.Document({})
    }
    for (const [keyPath, value] of Object.entries(fields)) {
      const path = String(keyPath).split('.').filter(Boolean)
      if (!path.length) continue
      doc.setIn(path, value)
    }
    this._writeAtomic(file, doc.toString())
    this.config = {}
    return true
  }

  getData (name, { strict = false } = {}) {
    const file = `${this.dataPath}/${name}`
    try {
      const ext = name.split('.').pop()
      const data = fs.readFileSync(file, 'utf8')
      return ext === 'yaml' ? YAML.parse(data) : JSON.parse(data)
    } catch (e) {
      if (e.code === 'ENOENT') return strict ? undefined : {}
      logger.error(`[兑换插件]读取数据 ${name} 失败`)
      if (strict) throw e
      return {}
    }
  }

  setData (name, data) {
    const file = `${this.dataPath}/${name}`
    const ext = name.split('.').pop()
    const content = ext === 'yaml' ? YAML.stringify(data) : JSON.stringify(data, null, 2)
    try {
      this._writeAtomic(file, content)
    } catch (e) {
      logger.error(`[兑换插件]写入数据 ${name} 失败: ${e.message}`)
      throw e
    }
  }

  /** 临时文件 + rename，避免写到一半被读到或进程中断留下半截 JSON */
  _writeAtomic (file, content) {
    fs.mkdirSync(this.dataPath, { recursive: true })
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
    try {
      fs.writeFileSync(tmp, content, 'utf8')
      fs.renameSync(tmp, file)
    } catch (e) {
      // 原子替换失败时保留原文件，不能改用直接覆盖。
      try { fs.unlinkSync(tmp) } catch {}
      throw e
    }
  }
}

export default new Cfg()
