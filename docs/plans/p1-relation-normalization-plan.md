# P1：关系归一化详细实施计划（Plan 冻结版）

> 本文只冻结实施方案与边界，不构成产品实现、合同修订、A0-R、B/C 或生产准入授权。
> 本文件中的算法、接口和验收均为待实施规范；当前产品行为仍由代码与
> `docs/contracts/universal-structural-explore-v1.md` 决定。

## One-page overview

### Decision

Decision: approve。独立 Standards/Spec 终审确认 B1-B8、F1-F5 全部关闭，批准对象仅为
本详细 Plan 与边界冻结；原技术送审稿（修订前证据）SHA-256 为
`8a1ea3400d38dad190101fd63b02a5597a4f0e21e6224e2047b7f73eed649a7c`；
first-valid-v1 澄清送审稿 SHA-256 为
`ccf133ae13a162b37c52b540a951838c7d5db27fccbdaf21665ab5f203aa98bd`。
后续首轮实施已获 Human 限定授权，但产品准入仍为 **blocking**：实施前固定代码/测试 fixed-point、
owner 和验收证据路径。Plan 冻结不证明当前产品正确，也不解锁 P2/P3、A0-R 或 B/C。

### Summary

为显式 universal-v1 修复 Edge→EvidenceRelation 的位置、来源、方向和身份，并让缺 source-site 的义务诚实降级；面向维护者与使用结构证据的 Agent，原因是 A0 已证实转换与关系身份缺口。

### Platforms and scope

TypeScript/Node、现有 SQLite/rust-hybrid 固定快照、Windows/Linux/macOS；只改未来获批的 universal-v1 内部适配与必要闭包，不改变默认 legacy/transport。

### Ownership and tracking

- Decision owner：Human。
- Engineering owner：首轮 P1-a～P1-d 由 Human 于 2026-12-02 指派本轮执行代理。
- Standards/Spec reviewer：独立评审代理；本阶段只给建议，不替代 Human 决策。
- Tracking：`semantic-retrieval-roadmap` 的 `1-9-16`，仅表示过程状态。
- Source / Evidence pointer：[A0 报告](../../.workbuddy/agent-eval/2026-11-19-query-evidence-a0/a0-report.md)、A0 原始观察、现有合同及本文件列出的源码 fixed-point。

### Authorization boundary

- Decision owner：Human。
- Engineering owner：首轮 P1-a～P1-d 由 Human 于 2026-12-02 指派本轮执行代理。
- 原 Plan 阶段范围：只读盘点、详细 Plan、独立 Standards/Spec 评审、边界冻结；该阶段已完成。
- 后续实施范围：Human 已显式授权 P1-a～P1-d；允许批准的规范化、展开、闭包和只读重放测试。
- 持续排除：重新索引固定证据、schema/EXTRACTION_VERSION/公开协议变更、
  P2/P3、A0-R、B/C、D、P0 剩余语言缺口、五仓正式复验、自动 commit/push/PR。
- 实施启动条件已满足：Human 显式授权并冻结实现 fixed-point；完成验收仍须逐项证据。

## Problem and goals

### Know Why

A0 在五个既有 fixed-commit 快照上观察到：

- 固定 requiredFiles 的 2,237 条去重 incident edges 均有可用 `line`；
- 真实 `expandFromAnchors()` 产生 19,942 条 `EvidenceRelation`，但 `site`、
  `provenance.source`、`resolver`、`registeredAt` 全部缺失；
- 当前 `composeRelationId()` 不含 `Edge.line/column`，同端点、同 kind、同语义的
  不同调用点可能碰撞并被 `Map.has()` 丢弃；
- 当前闭包仅凭 direct-call 邻接即可生成 `returned` requirement，即使其 `site` 缺失。

因此 P1 同时修复**转换完整性、关系身份、方向保持和缺 site 时的失败闭合**，不是单纯补字段。
P0 缺边与 P1 转换缺字段独立：P1 不创造图中不存在的调用关系。

证据输入：

- A0 报告：`.workbuddy/agent-eval/2026-11-19-query-evidence-a0/a0-report.md`。
- A0 原始观察 SHA-256：`0808943cebf4b9cf78e12d7f82a30edd83bc353ee52f20f276fe5acb055d360b`。
- A0 脚本 SHA-256：`80f010d46c5dc824f72d80861ccd4c93ff0cf85c53e1f8aca0bc9e31c5c2e97a`。
- A0 源基线：`a5db45766d01c94e925780b60b96cbee52926d0e`。
- 本 Plan 只读代码 fixed-point：主工作区 `4a695a0c89ea65bb96984de4fe9ae9258dbc91c6`。

### Goals / Non-goals / Assumptions / Constraints

Goals：真实位置可定位、原始方向不反转、复合身份无调用点碰撞、缺失证据不闭合；Non-goals：补造缺边、实现 P2/P3、重释自然语言义务或改变默认产品。Assumptions：P1 使用既有 Edge/Node/metadata，不假定未知 provenance 存在。Constraints：无 schema/EXTRACTION_VERSION/公开协议变更，所有实现另需 Human 授权。

## Design

### Implementation clarification — first valid v1 (Human, 2026-12-02)

本澄清只消除实施中发现的文法歧义，不扩大 P1 范围、不改变授权切片。Human 明确选择：
当前未提交、未合入且未发布的错误 `relation-v1` canonical 草案与 golden 全部作废，不构成既有
v1 兼容承诺；本 Plan 定义的是**首个合规 `relation-v1`**，无需升 `relation-v2`。原冻结文件
SHA-256 保留为修订前证据，不声称字节未变。

1. observation file identity 条件编码：source node 存在且路径合法时，编码规范化 `filePath`，
   `sourceFileRaw=absent`；路径非法时 `filePath=absent`，以 `sourceFileRaw` 编码原始路径
   RawValue；source node 缺失时二者均 absent。原始 `sourceNode.filePath` 始终保留供审计。
   因此 Windows/POSIX 分隔符等价，不同非法路径也不会折叠。
2. observation record 明列 `rawLine/rawColumn`（完整 RawValue）及 position states；顶层原始值
   仍保留。这里的重复是冻结的可审计结构，不得由实现省略。
3. candidate `arity`：`absent=0x00`，`present=0x01 || bytes(u64(n))`；`u64(n)` 为 8-byte
   unsigned big-endian，`n` 为 `0 <= n <= 2^53-1` 的整数。拒绝其他值。
4. `composeRelationId()` 只接收完整 normalization result，不接收 raw Edge、semantics 参数或
   默认空端点；测试从真实 normalization result 调用。
5. 当前旧持久化 Edge 没有可判定的 producer/occurrence-file 合同，位置归属默认 unverified。
   这是 fail-closed 最低实现，不宣称所有 producer 永不可证明，也不以 resolver/origin 恢复
   source-proven。

### Alternatives considered

| Alternative | Trade-off | Decision |
| --- | --- | --- |
| 只补 `site`，不改 ID/闭包 | 改动小，但仍碰撞且缺 site 可 returned | 拒绝 |
| 在索引期持久化新关系表 | 位置完整但需 schema/迁移，扩大 P1 | 拒绝；读取侧足够表达现有事实 |
| 单一纯规范化 + 版本化复合 ID + 必要 fail-closed | 无 DB 迁移，可复算；需更新内部引用与旧断言 | 选定，待独立评审 |

### Do What

### 1. 范围、分层与不变量

实施范围限定为显式 `DefaultExploreApplication('universal-v1')` 的内部关系适配与
必要闭包防线：

```text
固定快照上的原始 Edge/Node/metadata
  -> 纯规范化：事实、原始方向、occurrence identity、可定位性
  -> EvidenceRelation（可仅为 graph assertion，site/provenance 保持 unknown）
  -> 闭包：目标/角色/方向可证明时才选择 source requirement
  -> acquisition：root-confined 读取、content hash、行范围验证
  -> delivery：materialization / disposition / claim
```

四层失败不得互相顶替：可规范化不等于位置可定位，位置可定位不等于源码读取成功，
源码读取成功也不证明 P3 已有真实 SQLite read transaction。`snapshot.assertActive()` 只沿用
现有边界，不扩写为 P3 能力。

1. 每条原始 occurrence 在调用侧登记一次观察；同一 occurrence 经 incoming/outgoing 重入得到
   相同 ID 和深度等价值，不要求 JS 引用相等。DB 重复行先按真实字段比对，不靠 rowid 或
   last-write-wins 伪造唯一身份。
2. 保留 `Edge.source -> Edge.target` 的原始语义方向，不因遍历方向交换端点。
3. 分别保存观测位置 `observationSite` 与角色位置 `registeredAt`；只有真实事实支持时才写入
   `site` 与 `provenance.source`，二者不得互相覆盖。`observationSite` 是内部带可选 column 的
   位置，现有公开 `SourceLocation` 仍只承载可物化的行范围。
4. 从 `edgeOrigin`、真实 `metadata.resolvedBy/synthesizedBy` 和可验证候选事实构造 provenance；
   缺失保持缺失。旧 `unresolved_refs.candidates` 是限定名字符串数组，不能冒充
   `SymbolIdentity[]`。
5. 原始 line 与可选 column 均参与 `rawOccurrenceIdentity`，包括非法位置和无合法
   `SourceLocation` 的关系。raw identity 与已验证 `observationSite` 是两个不同对象，不能由
   ID 编码合法性反推位置合法性。当前模型无法证明同端点、同原始位置、同完整 raw metadata、
   同 provenance 的两行是不同语义事实；完全相同的公开字段折叠为同一逻辑关系，并在原始读取
   报告中单列，不宣称识别数据库 rowid。
6. 对需要源码位置但无合法 observation/角色 site 的关系，保留 graph assertion、omitted source
   requirement 和 `graph-semantics-blocker`，不得返回 `complete`。
7. 每条 normalization blocker 都有确定的内部账本传播路径，不能只留在私有计数；其归属与对
   `complete` 的影响见 §6。完整 raw metadata 参与身份，不假定 `via/field/event/confidence`
   等未命名事实可忽略。
8. 图原始方向、BFS 发现方向和义务方向分开处理。当前 `QueryObligation` 没有结构化方向，P1
   不从关键词、端点或 ID 猜测 incoming/outgoing/either，也不允许任意相邻边闭合该义务。
   目标/角色/方向的结构化解释留给另行授权的 B/C；P1 只做保守失败闭合。
9. `classifyEdgeSemantics()` 把 heuristic `calls` 等归类为 direct-call 只表示当前内部候选语义，
   不自动证明确定执行、registration 或 scheduling。P1 不凭 `registeredAt` 或 synthesizer 名称
   将 direct-call 升格为角色事实；真正的角色提升需要独立图语义评审。

不修改默认 legacy composition、CLI/MCP 默认行为、公开 ToolResult、NodeKind/EdgeKind、
schema、`EXTRACTION_VERSION` 或 Rust/TS 节点 ID。P1 不需要数据库迁移：现有读取侧只投影
已有事实，不把 DB rowid 当成公共 Edge 身份，也不要求重建旧索引。

### 2. 单一规范化入口与原始事实保持

把 outgoing/incoming 两个分支的重复对象字面量收敛为一个纯函数，建议逻辑接口：

```text
normalizeEvidenceRelation(edge, endpointNodes): {
  relation: EvidenceRelation
  rawOccurrenceIdentity: canonical raw edge + full raw metadata
  observationSite?: { filePath: string; line: number; column?: number }
  blockers: Array<{ relationId; code; detail }>
}
```

输入只允许当前 Edge 和同一图读取端口提供的端点 Node；不得读取查询、rubric、任务 ID、
仓库名、预期文件或环境开关。端点 Node 从每次邻接读取后立即读取并复用，保证纯函数无 IO，
不承诺 SQL 层事务。若缺失 source/target node，不丢弃 edge 的 graph assertion，必须记录诊断。

规范化结果至少满足：

```text
sourceNodeId = edge.source
targetNodeId = edge.target
kind = edge.kind
semantics = classifyEdgeSemantics(edge.kind)
certainty = deriveEdgeCertainty(edge)  // 不因字段补齐而升格
provenance = normalizeEdgeProvenance(edge, observationSite, registeredAt)
site = observationSite 的有效行范围；绝不回退为 registeredAt/target 定义行
residuals = []  // 除已有真实替代关系外，不反造候选或 discarded alternatives
```

line/column 保留为原始事实：合法值进入 raw identity；缺失显式 absent；类型错误、负数、非有限
或非安全整数进入 invalid 分支，记为 `invalid-occurrence-position`，不得静默归一成 absent/0。
`column` 的有效输入为 0-based 非负安全整数；`line` 为 1-based 正安全整数。若 line 无效，
即使有 column 也不生成 `site`，原始值仍进入身份和有界诊断，不把非法位置写进公开
SourceLocation。

### 3. Source site 规范

#### 3.1 观测位置与文件归属

`Edge.line/column` 描述 relationship occurrence。`line` 可来自 AST 节点、reference、装饰器或
合成边声明范围；不能对所有 kind 一概断言为精确 call token，也不能从 `edge.source` 无条件
推断文件。P1 采用以下保守投影：

```text
rawOccurrenceIdentity = full raw Edge facts (including invalid values)
observationSite = candidate only when attribution is independently provable
site = { filePath, startLine: line, endLine: line } when structurally valid
```

P1-a 先建立 edge-producer/位置归属登记表，按真实生成 seam 分类，而不是按仓库或任务特判。
对解析器直接产生的、其定义明确以当前 source symbol 内 AST/reference 节点位置写出的边，
**该生成合同**是文件归属依据，可投影到 `getNode(edge.source).filePath`。只有 kind 名称、
`edgeOrigin` 或 source 节点定义范围不构成该证明。已核实的 Go 反例是
`goCrossFileMethodContainsEdges()`：owner 与 method 只需同目录，却把 `method.startLine` 写到
owner->method 的 contains 边；该位置可能属于 target 文件。P1 不猜应改用哪一端，site 保持 absent。

除有明确、版本化的 producer 位置合同外，任何 synthetic/finalization/framework 边默认
`attribution=unverified`。不能因为 target 行恰好落在 source 声明范围内就接受。未来要新增
归属合同，必须先以 producer 实现/测试证明，再在 P1 登记表中追加；不得借此扩大 P0 提取修复。

只有以下条件全部成立才生成 `site` 与 `provenance.source`：

- `attribution=source-proven` 有上述可审计 producer 合同；其他 attribution 不生成 observation site；
- source node 存在，且 `filePath` 是非空 root-relative 规范路径；路径规则见 §5 的统一文法；
- `edge.line` 是 1-based 正安全整数；`edge.column` 若存在则是 0-based 非负安全整数；
- line 在 source node 的声明范围内。这是 source-proven 位置的必要一致性检查，不是独立的
  文件归属证明；范围不符时记 `invalid-observation-position`，不能转移文件或丢边；
- 不将 line 自动扩展为方法定义，不使用 target node 的 startLine/endLine，也不以 source node
  的定义范围覆盖 occurrence。

P1 在 normalization 阶段只做归属/结构可定位性判断。文件是否存在、content hash 是否匹配、
行范围是否可物化，由现有 acquisition 阶段的 root-confined reader 验证；规范化失败或缺失位置
产生 `graph-semantics-blocker`，不触发 IO 猜 AST 范围，不将文件读取结果倒填为图事实。

#### 3.2 注册位置不是观测位置

`metadata.registeredAt` 的现存字符串格式按现有生产事实兼容解析：

```text
<root-relative filePath>:<1-based line>
```

只接受最后一个冒号前为合法相对路径、冒号后为安全正整数的形态；Windows 驱动器绝对路径、
`..` 逃逸、空路径、额外尾随内容、0/负数/非数字均拒绝。解析结果只进入
`provenance.registeredAt`；`site` 和 `provenance.source` 不因它存在而被赋值。

如果同时有合法 `edge.line/column` 和 `registeredAt`，两者都保留，ID 中分别编码；冲突只作
诊断，不合并成伪位置。若只有 registeredAt，没有 observationSite，关系仍是 graph assertion，
invocation/scheduling 等 source requirement 为 `omitted`；只有真正 registration 义务、且该角色
已由后续结构化事实确认时，registeredAt 才可作为其角色位置。P1 不因 heuristic `calls` 加
registeredAt 自动产生 registration-site returned。

#### 3.3 缺失与冲突

- 无 line 且无合法 registeredAt：`site`、`provenance.source`、`provenance.registeredAt` 均缺省；
- source node 不存在或路径/位置非法：关系可保留为 graph assertion，但必须产生可计数诊断；
- 不用空对象、`0:0`、项目根、source/target 定义范围代替 unknown；
- 不在 P1 通过读取源码文本“猜测”真实 AST 范围； acquisition 仍按现有 read ceilings 和
  `omitted`/`source-unavailable`/`source-changed` 规则独立报告。

### 4. Provenance 与 candidates

```text
origin = edge.edgeOrigin when present
resolver = metadata.resolvedBy when it is a non-empty bounded string
synthesizedBy = metadata.synthesizedBy under the same validation
source = normalized observation site only
registeredAt = normalized registration site only
candidates = validated SymbolIdentity[] only when genuinely present
```

规则：

- 不把 `synthesizedBy` 复制为 `resolver`；两者语义不同；
- 不因 origin=`tree-sitter`/`rust-finalization` 就补造 resolver 名称；
- metadata 类型错误、超长字符串、非数组 candidates 均不进入结果，记录有界诊断；
- candidate 的 name/location 必须存在，container/parameterTypes/arity 保持可选；仅字符串
  qualified-name candidates 缺少可验证的 SymbolIdentity，保持 unknown，不反造成 candidates；
- 真候选用下述 canonical field encoding 去重、排序，不直接复用有分隔符歧义的
  `symbolIdentityKey()` 作为 ID 编码；相同 candidate 集合不因 metadata 键序改变；
- 无真实 candidate 数据时 `candidates` 缺省，`residuals=[]`；仅当该 edge 的真实来源包含
  unresolved/discarded alternatives 且无法恢复 SymbolIdentity 时，产生
  `unavailable-candidate-identity` blocker。完全没有候选信息不能自动推断曾有 alternatives。
  空数组不解释为“已证明没有候选”，也不单独构成 blocker。

建议内部诊断只记录固定 reason code 和计数，例如 `invalid-site`、`invalid-registered-at`、
`invalid-provenance-field`、`unverified-position-attribution`、
`unavailable-candidate-identity`；不默认进入公开 ToolResult。每个 blocker 仍须按 §6 汇入
内部 EvidenceGap，不得因诊断限长而消失。
字符串上限和诊断总量必须在实施 fixed-point 中冻结，达到上限只影响诊断详细度，不吞掉原始
关系或让 requirement 变成 returned。

### 5. 复合 relation ID 与公开兼容盘点

采用**版本化、无歧义的规范二进制字段编码**，避免 `:`、`→`、换行等出现在路径/名称中时产生
歧义。`composeRelationId()` 只接收完整 normalization result，不再独立解析 metadata。
逻辑字段顺序固定为：

```text
"relation-v1"
sourceNodeId
targetNodeId
kind
semantics
origin
rawLine = RawValue
rawColumn = RawValue
rawMetadata = absent or complete canonical RawValue graph
observation = { attribution state, file state/value, sourceFileRaw,
  rawLine = RawValue, rawColumn = RawValue, lineState, columnState }
resolver = validated metadata.resolvedBy or absent
synthesizedBy = validated metadata.synthesizedBy or absent
registeredAt = { raw metadata value, parsed filePath/line or invalid state }
candidates = absent, validated-empty, or canonical SymbolIdentity records
```

完整 raw metadata 是身份的一部分，不是可选优化；规范化派生字段保留用于审计，不替代 raw facts。
所有 record 先编码固定 `u32(fieldCount)`，每个字段为 `bytes(UTF-8 fieldName)` +
`bytes(encodedFieldValue)`；因此每个字段、record 和数组项均有长度前缀，absent/present 不带
隐含位置解释。

规范编码的精确规则（实现测试直接照此复算，不使用 localeCompare）：

1. **统一路径文法**：只接受非空 UTF-8 root-relative 路径。原始 `\` 先转 `/`，之后不得以 `/`
   开头，不得匹配 Windows drive/UNC/扩展路径，不得含 NUL、空段、`.` 或 `..`；不做 Unicode
   normalization、大小写折叠、symlink 或真实路径猜测。observation/registeredAt/ID 共用此
   `parseRootRelativePath()`；解析失败的 raw string 仍可进 RawValue，但不能成为公开位置。
2. `u32(n)` 为 4-byte unsigned big-endian；`bytes` 前置 `u32(byte length)`。
   `tagged-absent = 0x00`，`tagged-present = 0x01 || bytes(value)`；空字符串不是合法
   endpoint/kind/semantics/name/location。集合本身 absent 用 `0x00`，present 用 `0x01 ||
   u32(count) || items`；validated-empty (`count=0`) 与 absent 不同。
3. **RawValue 是带类型标签的长度前缀记录**：`null/false/true/undefined` 各有独立标签；
   finite number 用 8-byte IEEE-754 big-endian 保留 `-0`，NaN/+Infinity/-Infinity 各有独立
   标签；bigint 用有符号十进制 ASCII bytes。合法 Unicode string 用 UTF-8 bytes；含 lone
   surrogate 的 JS string 用独立 `ill-formed-string` 标签 + UTF-16LE code-unit bytes，不能经
   UTF-8 replacement 合并。
4. Raw array 保留顺序，编码 `u32(count)` 和逐项长度前缀 RawValue；raw plain object 编码
   `u32(count)`，key 按**原始 JS string 的 UTF-16 code units**无符号字典序排序，再编码
   key（RawValue string）和 value。数组不打乱，metadata 对象键序不影响 ID。Date、Map、Set、
   prototype/accessor、循环引用、function/symbol 等不可确定规范化输入不得调用用户代码或
   toJSON；记录 `unsupported-raw-metadata`，operation 失败为 `graph-unavailable`，raw replay
   保留异常位置，不能生成可合并的逻辑 relation。
5. rawLine/rawColumn 直接编码完整 RawValue；另给 observation position state：
   `absent / valid / invalid`。合法 line/column 才分别按 1-based/0-based 安全整数解释。
   `invalid` 不会编码成 absent/0；不同非法类型/值仍可由 RawValue 区分。
6. observation file state 为 `unavailable-source-node / attributed-valid /
   unattributed-or-invalid`。只有 attributed-valid 可生成公开 site；其他状态按本 Plan 的
   first-valid-v1 澄清条件编码规范化路径或非法原路径 RawValue，缺失 source node 为 absent。
   rawLine/rawColumn 也在 observation record 内以完整 RawValue 编码；attribution state 本身进入 ID。
7. registeredAt 同时编码 raw metadata RawValue 和 parse state (`absent/valid/invalid`)；合法时
   编码统一规范路径与十进制 ASCII 行号（前导零只允许 `"0"`）。column absent 与合法 `0`
   不同；公开 SourceLocation 的 start/end line 不替代原始 column。
8. candidate 按 `name, container, location, parameterTypes, arity` 顺序编码，每个可选字段用
   present/absent tag；parameterTypes 编码 `u32(count)` 后逐项 `bytes`。arity 按本 Plan 的
   first-valid-v1 澄清编码：present 后为 `bytes(8-byte unsigned big-endian u64)`，只接受非负
   安全整数，不能由实现自行选择十进制字符串或其他宽度/端序。
   candidates 先按完整编码作**逐字节无符号字典序**排序、精确去重，再编码集合标签、count
   和各项长度前缀记录。parameterTypes 自身保留顺序，不排序。
9. 最终编码依序连接各字段/record；ID 为 ASCII `"rel-v1-"` + 小写 SHA-256 hex（完整编码，
   无截断）。ID 不编码 BFS discovery direction、node 定义范围、诊断文本或 acquisition 结果。
   raw metadata digest 不替代完整 canonical bytes：先以完整 bytes 构成身份，再统一 hash。

身份不变量：

- 同一原始 occurrence 从 incoming/outgoing 重入得到同一 ID；
- 同端点、同 kind、不同 line/column 的调用点得到不同 ID；缺失 column 与 column=0 不同；
- 同端点与位置、不同 resolver/synthesizer、真实 candidate 集合或任一 raw metadata 字段得到
  不同 ID；仅 `via`、`field`、`event`、`confidence` 不同也不得折叠；
- metadata 对象键序、邻接返回顺序、Windows/POSIX 路径分隔符差异不改变 ID；数组顺序改变
  是 raw fact 改变，不得归一化为相同；
- 缺失字段用显式 absent 标记，非法值用独立 RawValue/invalid 分支，不与空字符串或 absent 混淆；
- 规范字段相同即同一逻辑关系，规范字段不同即不同 ID；若真实测试发现不同事实得到同 ID，
  停止实施并保留两条原始记录，绝不用计数器、rowid 或 last-write-wins 消碰。

P1-a 必须同时提交 canonical identity vectors：覆盖 absent/present/validated-empty、分隔符/冒号、
`/abs`、drive、UNC、`a//b`、`./a`、`..`、非 ASCII、lone surrogate、组合字符、CRLF/Unicode 分隔、
column=0/absent、非法 line/column 各类型、大整数/NaN/Infinity/-0、重复候选、参数顺序、对象键
排列、数组顺序，以及仅 via/field/event/confidence 不同。
每向量包含原始输入、规范化字段、规范编码 hex 和预期 ID；若规范编码改变，必须升 ID 版本，
不能悄悄改同一 `rel-v1-` 的含义。

兼容范围固定为：

- `composeRelationId()` 与 `expandFromAnchors()` 是显式 universal-v1 的内部 TypeScript seam，
  不在 `src/index.ts` 公共 API 导出；P1 不宣称它们可对外稳定使用。
- relation ID 会进入 trace ID、`viaRelationId`、requirement/claim 引用和 compact skeleton Markdown；
  同一 batch 内必须原子替换，新增/删除调用点会改变 trace 和 skeleton，属于需审查的实验输出差异。
- legacy、默认 CLI/MCP ToolResult 和持久化 DB 不应出现新 ID；无 DB 持久迁移、无旧 ID 双写。
- 实施前完成全仓 export/transport/report/persisted-ID 搜索及 legacy 快照对照。若发现外部稳定
  relation ID 承诺或默认输出泄漏，停止 P1，先做 additive compatibility / deprecation 评审。

### 6. 方向、角色与闭包边界

`EvidenceRelation` 永远保存图原始方向。incoming/outgoing 只是发现方式，不是 relation 字段：

- 从 outgoing 发现：沿 source->target 访问 target；
- 从 incoming 发现：仍保存 source->target，但访问 source；
- 同一条边从两端发现时不新增反向 relation；
- `viaRelationId` 只表达 BFS 发现路径，不反转 relation 语义。

义务方向不是本切片可自由选择的实现细节：当前 `QueryObligation` 没有结构化 direction，
`interpretQuery()` 只保留关键词角色和 anchor；`closeObligations()` 当前会接受任意 touching
relation。P1 因此采用下表的保守最低条件，不新增自然语言方向推断：

| relation / obligation | 可 returned 的最低条件 | 缺失或不可证明时 |
| --- | --- | --- |
| invocation-site / direct-call | 后续结构化目标、角色、incoming/outgoing/either 方向均匹配，且有合法 observation site | P1 对方向不明义务不选 returned；已选 source requirement 无 site 时 `omitted` + blocker |
| registration-site / registration | 真实 registration 语义、结构化方向与 registeredAt 均匹配 | P1 不由 heuristic calls 升格；无合法 registeredAt 时 `omitted` |
| scheduling-site / scheduling | 真实调度语义、结构化方向与对应 observation/角色 site 均匹配 | P1 不发明调度事实；source requirement `omitted` |
| condition/state/alternative/exception | 后续结构化角色事实与对应 site 匹配 | P1 禁止借任意 direct-call site 闭合；保留 blocker |
| supporting path relation | 仅作 graph assertion 可保留；若声称源码证据则必须 observation site 成功 acquisition | 无源码位置时 supporting requirement `omitted`，不得替代 required 证据 |

这不是“方向问题已解决”，而是把方向推断明确留给 B/C 并阻断旧的双向误闭合。P1 实施只允许
fail-closed 的既有字段/目标绑定修补，不在闭包中实现自然语言方向解析；若必须给
`QueryObligation` 增加结构化方向才能避免伪造状态，应停止该部分并交回 B/C，而非扩大 P1。

`addRequirement()` 不再无条件返回 returned。闭包阶段先建立 graph-backed requirement，
没有合法角色位置或 observation site 时立即写 `disposition=omitted`、
`reasonCode=graph-semantics-blocker` 并关联 gap；有位置但 acquisition 未成功时沿用现有
`omitted` 与 `source-unavailable`/`source-changed` 等。只有 acquisition 成功的 source atom
才能保持 returned。缺失/无效 provenance 本身不升格 certainty。

normalization blocker 使用以下**强制内部传播链**：

```text
ExpansionResult.relationBlockers[{ relationId, code }]
  -> UniversalExploreApplication 转为内部 EvidenceGap
  -> 关联 relation 的 requirement / required obligation
  -> requiredObligationGapIds / CoverageLedger
```

- `ResidualRelation` 只表达真实替代关系，不能充当通用诊断容器。P1-b 在内部
  `ExpansionResult` 增加 blocker 列表；P1-c 显式消费，不能仅留在 diagnostics。
- gap ID 采用稳定的 `gap-relation-${relationId}-${code}`；有 requirement 链接时同时把对应
  requirement 设为 `omitted + graph-semantics-blocker`，并为其 obligation 设置/派生
  `gap-${obligation.id}`。不得改动 disposition 派生顺序来传递 blocker。
- 任一与 required obligation 相关的 blocker 都是 required gap，即使 definition requirement
  returned 且 acquisition 成功，也不能 complete。candidate identity 不可恢复但义务方向不明时，
  obligation 保持非 satisfied，blocker 同时进入该 obligation 的 gap 链。
- 若 blocker 能定位 relation、但当前没有任何 obligation 引用它，则记 operation-level
  `gap-relation-*`。保守策略是**所有 normalization blocker 均禁止本次结果 complete**，包括仅
  supporting relation 上的 blocker；supporting requirement 仍按自身 supporting 语义派生，不能借
  operation-level gate 改写所有 obligation disposition。
- operation-level blocker 必须进入现有内部 `ExploreReport.coverage.gaps` 和结果状态计算；
  不新增公开 ToolResult 字段。`hasRequiredGap` 的内部计算须显式包含该集合，不能只靠 gap ID
  恰好等于 requirement ID 才生效。
- 私有 reason/count 可限长，但每个 relation blocker 至少保留 stable ID、code 和关联状态；
  达到上限不能删除阻断效果。诊断无法安全生成 relation ID 时按上节 unsupported raw metadata
  的 `graph-unavailable` 处理，不制造空关系结果。

required obligation 的最终状态必须继续调用 `deriveObligationDisposition()`，顺序固定为
**unresolved links -> omitted -> degraded -> returned**，不可调换。P1 不以“至少有一条关系”
掩盖无效候选、角色不明或方向不匹配，也不把 `omitted` 改成 `degraded` 迎合旧测试。
`complete` 只允许在全部 required obligation satisfied、required requirements returned、无 required
gap 时出现；condition/state/alternative/exception 无真实角色事实时保持未闭合。

## Rollout, recovery, and lifecycle

### 兼容、迁移与回滚

### 兼容

- 仅显式 universal-v1 内部关系模型与实验 skeleton 变化；legacy 与默认 transport 不变；
- 不增加 DB 列、不改变持久 schema、不要求重建旧索引；旧数据库字段只按原含义读取；
- relation/trace/requirement/claim/report 同批引用统一替换，不能留下悬空旧 ID；
- 不保留双 ID 并行映射来制造兼容假象；发现公开稳定承诺或持久引用即停止并先做兼容评审；
- 不扩 `SourceLocation.column`，不新增公开诊断字段，不改变 `complete`/`partial` 的既有含义。

### Rollback / recovery

- 以独立 P1 实现变更回退，不回滚 P0a/P0b 或其他切片；不修改旧数据库，不需数据逆迁移；
- 回退后 legacy 无需迁移；universal-v1 整体返回旧实验实现，不保留半新半旧 ID/闭包；
- 任一调用点碰撞、错误文件/行、反向边误闭合、缺 site 仍 complete、默认公开输出意外变化即停止；
- canonical vector 不符、相同事实被 last-write-wins 隐藏、性能超红线亦暂停实施合入；
- 不通过提高预算、删除负例、修改 A0 基线、重定性能阈值或把 residual 隐藏来转绿。

### 实施切片 / Rollout strategy（需另行授权）

| 切片 | 范围与 fixed-point | 退出证据 / owner / 后续门 |
| --- | --- | --- |
| P1-a 纯规范化与 canonical identity | 锁定实施前代码/合同/A0 输入哈希；新增 helper、vectors、元数据/path 负例 | 一红一绿；无 IO；graph/evidence owner；只解锁 P1-b |
| P1-b expandFromAnchors 单入口与原始方向 | 两个遍历分支共用 helper；缓存以 ID 索引，原始 occurrence 报告独立 | incoming/outgoing 重入、line/column 保留、无丢边；graph owner；只解锁 P1-c |
| P1-c 闭包 fail-closed | 只修缺位置/角色/方向的保守闭合，不做自然语言方向推断 | 缺 site 不 returned/complete；角色不互借；disposition 顺序不变；evidence owner；只解锁 P1-d |
| P1-d 固定快照只读复验 | 实施 fixed-point + A0 原输入；隔离副本，不重新索引 | 原始 occurrence replay、acquisition、兼容、性能及独立实施复审；evaluation/performance owner；只提供 A0-R 输入 |

每个子切片单独红绿证据；任一未完成不得外推为 P1 整体完成。实施前由 Human 指派实际
graph/evidence/evaluation/performance owner，并冻结源码 commit、未提交 delta 清单、依赖/构建
版本、测试命令、产物目录和验收哈希。没有真实 owner 或 fixed-point 时保持未启动，不由 Plan
作者代填。

生命周期上，canonical vectors、reason codes、replay harness 和 A0 快照清单作为一组版本化维护；
任何变更必须说明输入/语义是否改变。默认关闭的私有诊断不得逐步泄漏为公开 ToolResult。
P1 实施后只申请 A0-R 的关系维度复审，不自动启动 P2/P3、B/C、D、五题复验或生产准入。

## Metrics and experiments

| Metric | Baseline | Unit / method | Target / threshold | Owner / unlock |
| --- | --- | --- | --- | --- |
| 有合法位置的转换 site 覆盖 | A0：2,237 条固定 incident edges 均有 usable line；旧输出 19,942 条去重 relation 全零 site | 原始 occurrence / relation count；同一快照、seed、邻接和 ceiling 重放 | 每个**文件归属已证明且位置合法**的 observation occurrence 都得到正确 source-file/line site；其余按 unverified/invalid 分类计数 | graph owner；仅解锁 P1 关系复审 |
| 调用点身份 | 当前 ID 不含 line/column | canonical vectors + raw occurrence/unique-ID counts | 规范字段不同则 ID 不同；同边重入同 ID；不同 line/column 不碰撞 | graph owner；P1-b 退出 |
| 缺 site 的 required 闭包 | 当前 direct-call 可无 site 而 returned | requirement/obligation 状态断言 | 0 个缺 site required source requirement 为 returned；0 个错误 complete | evidence owner；禁止错误闭合 |
| Explore 架构性能 | Linux-x64 `exploreMedianMs=239.5`；注册基线 3 次，现行检查 9 次 | ms；同平台/同 corpus/query/构建协议的九次 median | `(current-239.5)/239.5 <= 20%`；仅在基线适用时作硬门 | performance owner；P1-d 性能退出 |
| Index 架构性能 | Linux-x64 `indexMedianMs=2948`；注册基线 3 次，现行检查 9 次 | ms；既有 harness 九次 median，不因 P1 重建快照 | `(current-2948)/2948 <= 15%`；仅在基线适用时作硬门 | performance owner；不得借 P1 重定基线 |
| P2/P3 残余能力 | 当前邻接数组先读后截；snapshot 仅 backend/journalMode/dbSizeBytes | cap/cap+1、真实事务、same-size mutation 等既有 A0 blocker | P1 不声称改善；保留为 P2/P3 blocking | adapter/snapshot owner；不由 P1 解锁 |

性能基线来源：`docs/baselines/architecture-regression-v1.json` 与
`docs/contracts/architecture-regression-baseline-v1.md`。注册的 median-of-3 是既有锚点，不伪称
9 次；新检查按现行 9 次执行。没有同平台/同协议适用基线时只报告诊断，不发明硬门；已有
Linux 基线不得用于宣称 Windows/macOS 性能通过。P1 不新增索引工作，index 门仍用于证明没有
意外触及索引路径，不能从单次通过推断无性能影响。

Reproducible scenario：固定 A0 五仓数据库、原始 seed/邻接/ceiling 及 source acquisition 输入，
运行同一关系转换探针两次，比较原始 observation key、规范 ID、site、provenance、direction 与
reason 分布；交换邻接顺序和 metadata 键序，逻辑关系和 ID 必须一致。旧 19,942 只用于解释
零-site 基线，不设为输出总数目标。

## Principle considerations

### Performance

规范化不新增逐边 DB 往返；端点读取在既有邻接步骤复用并缓存，禁止为每条边重复查询。更多
候选、逐字段编码和 ID 哈希增加 CPU/内存；报告邻接读取数、原始 occurrence 数、去重 relation
数、source reads/bytes 和九次样本，不宣称零成本。P2/P3 的 DB 有界性与事务开销不在此归因。

### Simplicity and accessibility

对默认 CLI/MCP 与终端无障碍 **no material impact**，因为默认 legacy、公开 ToolResult、交互和
transport 不变；该结论须在 P1-d 用 legacy/默认 transport 对照实测确认，而非仅凭设计推断。
维护者只新增一个规范化入口与一套 canonical vectors，避免 incoming/outgoing 双份政策。
显式 universal-v1 skeleton 的 relation/trace ID 会改变，属实验输出的已声明差异。

### Security and privacy

输入是不可信索引 metadata 和 root-relative 源码位置；拒绝绝对路径、`..`、非有限/非整数值及
超长字段。无联网、凭据、执行源码或新全文持久化；诊断只保留固定 reason/count，不留不必要
源码。发生去重 key 冲突时保留冲突计数与有界原始字段摘要，不能用哈希遮蔽错误。

## Testing and validation

### 强制单元/集成矩阵

| 类别 | 正例 | 强制负例/边界 |
| --- | --- | --- |
| observation site | producer 归属已证明的 source 文件 + line 形成单行 SourceLocation；column 留在内部身份 | 缺 source node、line=0/非整数、超 source 范围、错误路径、target 定义行冒充 |
| 跨文件归属 | Go owner->method contains 不伪造 observation site，保留 graph assertion/raw identity | target 行超出 source 范围、恰好落在 source 范围都不得误认 source 文件 |
| registeredAt | 合法 file:line 仅进入 provenance.registeredAt | 绝对路径、`..`、冒号歧义、0/负数、registeredAt 冒充 observation site |
| provenance | origin/`resolvedBy`/synthesizedBy 原样规范化 | 错类型、超长输入、伪造 resolver、字符串 candidate 反造 SymbolIdentity |
| ID | 同边确定复算；不同 line/column/候选/解析器/raw metadata 均不同 | 分隔符注入、metadata 键序、column absent vs 0、last-write-wins、via/field/confidence 折叠 |
| 编码 | absent/present、UTF-8 长度、u32 大端、字节排序和整数编码 | Unicode 折叠、locale 排序、前导零、负数/非安全整数、参数列表歧义 |
| 方向 | outgoing/incoming 均保存 source->target | incoming 反向化、重复反向 relation、方向不明却闭合义务 |
| 闭包 | 只有已证明角色/方向/位置且 acquisition 成功才 returned | 无 site 仍 satisfied/complete、registeredAt 当 invocation、direct-call 当 condition |
| disposition | unresolved links -> omitted -> degraded -> returned 逐项验证 | 调换优先级、以 degraded 隐藏 omission、supporting 替代 required |
| blocker 传播 | definition/source returned 但 candidate identity blocker 仍非 complete；operation blocker 入账 | blocker 只留私有计数、supporting blocker 仍 complete、无归属 blocker 被丢弃 |
| acquisition | root-confined、content hash 和合法行范围成功物化 | 无位置、范围非法、hash 变化、读取失败与 ceiling 触发均 omitted |
| 跨平台 | 非 ASCII、Windows 分隔符归一、稳定字节排序 | 同逻辑边因平台/返回顺序得到不同 ID |
| 兼容 | Slice 3/4/5、真实 adapters、tsc、diff check、全引用链一致 | legacy/默认 transport 非预期变化、悬空 relation/trace/requirement/claim ID |

### 固定快照验收：原始 occurrence 重放

A0 的 2,237 是固定 requiredFiles 节点去重 incident edges 的计数；19,942 是旧
`expandFromAnchors()` 在五个既有快照上产生的 Map 去重 EvidenceRelation 计数。两者不是同一
分母。19,942 **不是**修复后的目标关系数，也不是完整逐条 golden；不得强行要求新输出仍为
19,942，也不得把旧样本上限 100 当成全量验收。

P1-d 使用同一 A0 五仓源码/数据库、原始查询和真实 anchors，记录：

- 每仓源码 commit、DB identity（路径、size、mtime、现有 fingerprint）、A0 脚本/观察哈希、
  P1 实施代码与构建哈希；
- anchors 输入及其规范化顺序；seed 的 canonical sort key 和原顺序；每轮 nodeId、
  outgoing/incoming 的原始数组顺序与读取序号；
- 每个 graph port 调用的 snapshot assertion 结果；读取 ceiling、visited ceiling、round ceiling、
  `exhausted/exhaustionReason`、unvisited nodes，及 acquisition 的 read/byte ceilings；
- 输入 `Edge` 原始字段、端点 Node 必要字段与 metadata 的稳定序列化字节/hash，不依赖 DB rowid
  或 JS 对象引用；
- 对每个原始 occurrence 计算完整 raw observation key：canonical raw edge（source/target/kind/
  line/column/edgeOrigin/**完整 raw metadata**）加 source endpoint 的原始身份/文件字段；使用 §5
  RawValue 编码，非法值也有可区分表示。重放另存 seed/round/discovery-direction/读取序号，不
  把它们混入逻辑 ID；该 key 用于重放关联，不是新的公开 relation ID，且不得吞掉重复行。

重放分两步：

1. **无修改重放**：在冻结输入副本上先重跑旧转换，核对原始读取路径、ceiling 与旧零-site
   观察；若相同 A0 输入已无法得到可比的 19,942，则记录基线不可重放原因，不能改分母掩盖。
2. **新实现重放**：使用相同 seeds、邻接数组和 ceiling，不在测试中 reorder 后才比较。随后再以
   固定 seed 变换邻接/metadata 键序做确定性对照，逻辑关系、ID 和诊断分布应不变，BFS
   first-discovery round/viaRelationId 的变化单列，不伪装成语义差异。

逐仓与总计报告以下分层，不以净变化抵销错误：

```text
raw adjacency rows / raw occurrences accepted / ceiling-truncated or unvisited
exact duplicate occurrences (same public edge fields)
new logical relation count / new unique-ID count / old logical relation count
ID collision pairs (must be 0; any pair is hard failure)
valid+source-proven observation site / unverified-position-attribution / invalid line /
missing source node / path failure
registeredAt-only / observation+registeredAt / neither
resolver present / synthesizedBy present / candidate identity unavailable
graph assertion retained / source requirements returned or omitted by reason
acquisition success / source unavailable / changed / too large / ceiling
```

验收要求：

- 每个**文件归属已证明且位置合法**的 observation occurrence 都得到 source endpoint 文件中的
  正确 line；其他有 line 的 occurrence 按 unverified/invalid 分类，不得为追求覆盖率伪造 site。
  不同 line/column 不得合并，incoming/outgoing 重入不得新增逻辑重复；
- 旧碰撞所隐藏的 occurrence 恢复后，新 relation 数允许增加；完全相同公开字段的 DB 重复行折叠
  时允许 relation 数减少，但必须在 exact duplicate 层可见，不能称为任意去重；
- 缺 resolver/candidate 的边保持 unknown，并单独计数；不得为凑“全字段非空”反造；
- 原始 graph assertion 不能因 site 缺失被删除；对应 required source requirement 必须 omitted，
  且完整结果不能 complete；
- acquisition 成功与 normalization 成功分别验收，P3 read-view 仍失败/未实现时不得宣称
  “同 read-view 已验证”；
- P1 验收不宣称五题通过、A0 整体通过、P2/P3 通过或生产准入。

### 性能与证据

- 关系规范化应无新增数据库往返；source node 在既有端点读取中复用，禁止为每条边重复查询；
- 保留规范化前后 raw occurrence/relation/unique-ID/candidate/diagnostic 数、source reads/bytes、
  运行环境与九次原始性能样本；
- 若新增 source 文件校验，记录真实读取数和字节，且受既有端口/预算约束；DB cap 和真实
  read-view 性能仍分别由 P2/P3 验收；
- 适用 Linux 注册基线时执行上述 15%/20% 硬门；Windows/macOS 或无匹配协议时只报告诊断。

## 边界与依赖

| 项目 | P1 负责 | 明确不负责 / 残余 blocker |
| --- | --- | --- |
| P0 / D / 语言缺口 | 暴露并保留缺失关系/身份 residual | 创造缺失节点/边、修 parser/resolver；P0 剩余语言缺口与 D 仍独立 |
| P2 | 不增加无界新读取；记录实际工作 | DB limit/cursor、cap/cap+1、稳定分页；当前 `.all()` 与先读后截仍 blocking |
| P3 | 沿用并断言传入 snapshot active | SQLite 事务所有权、same-size mutation 检测；当前 fingerprint 不足仍 blocking |
| B/C | 保持原始方向，缺证据失败闭合 | 查询 scope、义务方向/目标绑定、完整语义修复；方向不明不得闭合 |
| 合同/公开协议 | 实施现有合同已声明语义 | 静默修改合同、ToolResult、schema/version；如需扩列另走兼容评审 |

P1 完成后仍需独立实施复审；它只提供 A0-R 的关系归一化证据，不自动解除其他 blocker。

## Open decisions

以下为**实施前已定的保守决策**，不是留待实现者自行解释的语义空白：

| Question / decision | Evidence needed | Owner | Due / exit condition |
| --- | --- | --- | --- |
| SourceLocation 是否扩列：P1 不扩，column 仅进内部 occurrence identity | 若未来要求列级交付，提供真实合同需求 | contract owner + Human | 需要扩列时独立合同/兼容评审；**non-blocking for P1 Plan** |
| registeredAt 与 line 冲突：两者保留，registeredAt 不覆盖 observation/source | 现存合成边分类与冲突样本 | graph owner | P1-a 负例；角色不明保持 omitted；**blocking for implementation** |
| relation ID 是否已有公开稳定承诺：当前只读盘点未发现 src/index.ts 导出，skeleton 有实验输出 | 实施前 export/transport/report/persistence 全量搜索与默认输出对照 | application owner + Human | 若已公开，停止并先走兼容评审；**blocking for implementation** |
| 旧 19,942 的可比性：只作旧 Map 去重基线，不作新目标数/golden | raw occurrence replay、ceiling、duplicate/collision 分层 | evaluation owner | P1-d 全量报告；**blocking for implementation acceptance** |
| 当前义务无结构化方向：P1 不解释自然语言，只保守失败闭合 | 后续 B/C 的 ObligationBinding 与方向 fixture | evidence owner + Human | 若必须扩展结构化模型，交回 B/C，不扩大 P1；**blocking for directional closure** |
| 实施 owner、fixed-point、测试/证据路径 | Human 指派及实施前冻结清单 | Human + module owners | 实施授权前完成；**blocking for implementation，非 Plan 遗留项** |

## Review record

| Date | Reviewer / concern | Response / decision | Remaining risk |
| --- | --- | --- | --- |
| 2026-12-02 | 作者初稿；机械结构门禁 | 结构 PASS，manual-impact 理由需人工复核 | 结构通过不代表技术正确 |
| 2026-12-02 | 独立 Standards/Spec 初评 B1-B8：位置/provenance/ID/方向/闭包/重放/实施门 | Decision=revise；本轮逐项修正，见本 Plan §1-§6、固定快照验收、Metrics 与 Open decisions | 修订稿须独立复审；产品实现证据尚未产生 |
| 2026-12-02 | 修订稿独立 Standards/Spec 复审 #2 | Decision=revise：B1/B3/B5-B8 closed；B2/B4 open。新增完整 raw metadata、blocker 账本传播与送审稿 Decision 自洽问题 | 本轮 §1-§6/矩阵/replay 修订后须再次独立复审；不得提前冻结 |
| 2026-12-02 | 最终独立 Standards/Spec 复审 #3；技术送审 SHA-256 `8a1ea3400d38dad190101fd63b02a5597a4f0e21e6224e2047b7f73eed649a7c` | Decision=approve（仅 Plan）；B1-B8、F1-F5 全 closed，manual-impact 理由接受 | 仅登记 Decision 与修正失效链接后重算文件哈希；实施 owner/fixed-point/真实证据仍 blocking |
| 2026-12-02 | 独立实施复核 agent-e0303ad9-1c74-4239-a8ca-608e759e0b31 | 非法 source path 折叠、首个 v1 基线、arity 文法、observation 原始值和 composeRelationId seam 触发暂停 | Human 选择 first-valid-v1 澄清；待独立复核后再继续 P1-a 实现 |
| 2026-12-02 | 独立 Standards/Spec follow-up；澄清送审稿 SHA-256 `ccf133ae13a162b37c52b540a951838c7d5db27fccbdaf21665ab5f203aa98bd` | Decision=approve（仅五项澄清）；路径身份、observation 原始位置、arity u64 和 complete-result seam 均可实施；旧草案未提交、未发布，不构成 v1 兼容承诺 | 既有实施授权、owner/fixed-point 和验收门不变；不证明代码实现已完成 |

### Short-read acceptance

- 当前 Decision：**approve（仅 Plan）**；不是实施或生产批准。
- **blocking for implementation**：Human 新授权、owner/fixed-point、canonical vectors、公开兼容盘点、
  raw occurrence 复验、缺 site 失败闭合、适用性能门和独立实施复审。
- **non-blocking**：私有 helper 最终命名、诊断存放位置、SourceLocation 是否在未来扩列。
- 下一动作：Human 决定是否另行授权 P1-a；即使授权，也按切片逐道门执行，不自动进入后续切片。

## Plan 冻结判据

只有以下全部满足，才可把 1-9-16 的“Plan/边界冻结”标为完成：

- 独立 Standards/Spec 评审逐项对照现有合同、A0 与本 Plan；
- 所有 blocking finding 已修正并复审，或有 Human 明示的未决项；
- Plan 文件 SHA-256、评审证据和 fixed-point 被写入 roadmap；
- 路线图明确“Plan 完成 != P1 实现完成”，且仍未授权 P2/P3/A0-R/B/C。
