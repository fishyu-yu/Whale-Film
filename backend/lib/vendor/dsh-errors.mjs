// xrn1997/dsh-novel · Apache-2.0 · commit 7bb2d428a271f2ae02572ac403c3d27ae5a0c062
// 修改：移除 TypeScript 类型，调整本地 ESM 路径；其余语义保留。
                                                   

                                                             

export class EngineError extends Error {
           facet       
           segmentIndex        
           segmentRaw        
  constructor(message        , loc          ) {
    super(`[${loc.facet}#段${loc.segmentIndex}] ${message}（规则片段: ${JSON.stringify(loc.segmentRaw)}）`)
    this.name = new.target.name
    this.facet = loc.facet
    this.segmentIndex = loc.segmentIndex
    this.segmentRaw = loc.segmentRaw
  }
}

export class UnsupportedRuleError extends EngineError {}

export class RuleEvalError extends EngineError {
           hits        
  constructor(message        , loc                             ) {
    super(`${message}（命中 ${loc.hits} 个）`, loc)
    this.hits = loc.hits
  }
}

export class JsSandboxError extends EngineError {
           script        
           line                    
  constructor(message        , loc                                              ) {
    super(loc.line ? `${message}（第${loc.line}行）` : message, loc)
    this.script = loc.script
    this.line = loc.line
  }
}

export function isEngineError(e         )                   { return e instanceof EngineError }
