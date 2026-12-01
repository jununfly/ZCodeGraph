# 查询—证据身份断裂修复设计 (修订草稿)

> 本文是过程设计材料，不是合同修订、实施许可、生产准入或五仓通过证明。
> 当前五固定 commit 开发矩阵仍为 **FAIL**；本文修订不等于产品已修复。

## One-page overview

### Decision (决策)

Decision: revise。本文已回应上一轮评审的全部阻断意见，但 **A0 已执行且未通过**；
在图提取/关系归一化/真实读取/read-view 前置阻断解除、独立设计批准和分切片验收前，
不能标记为 `approve`，也不能直接进入 B/C 生产查询语义实现。

- 当前评审结论：**A0 BLOCKED，B/C 未开始；实施仍未授权**。
- A0 实测：19,942 条真实转换关系全部无 `site` 与 `provenance.source`；部分固定
  Python 方法无出边；保留上限不等于 DB/内存工作上限；逻辑 fingerprint 不是 SQLite
  read transaction。
- 旧版身份、义务、预算和审计模型缺口：已在本文给出设计约束；其实现证据仍属
  **blocking**。
- A0 报告：[只读实测与逐项判定](../../.workbuddy/agent-eval/2026-11-19-query-evidence-a0/a0-report.md)。
- 诊断字段的最终持久化位置、少量接口命名：属于 **non-blocking**，可在切片评审中确定。
- Decision owner：Human (未指定具体批准人，不预填批准)。
- Engineering owner：待 Human 指派；本文不代替模块所有者作实施承诺。
- Tracking：`semantic-retrieval-roadmap` 的 `1-9-11` 仅作跟踪，不代表 ready 或授权。

### Summary (摘要)

将显式 `universal-v1` 从“前若干自然语言 token 直接成为图锚点”改为“有界符号
发现、可验证身份绑定、目标关联义务、可审计证据”的流程。修复面向所有仓库的同一
算法，不允许 rubric、固定源码路径、仓库名或任务 ID 成为运行时知识。

### Platforms and scope (平台与范围)

- 范围：查询归一化、锚点发现、身份解析、图扩展与关系 provenance、义务闭包、
  内部 render model、独立评审 projection 及其测试。
- 环境：现有 TypeScript/Node、SQLite/rust-hybrid 索引、Windows/Linux/macOS；
  性能判定只使用已注册的对应平台基线。
- 固定评审输入：五个冻结源码 commit、原始完整 Prompt、默认 rust-hybrid、
  `maxFiles=20`、24,000 UTF-8 bytes delivery cap、显式
  `DefaultExploreApplication('universal-v1')`。
- 排除：默认 legacy composition、CLI/MCP 默认行为、Agent A/B、DES、pilot、
  paired-runs、Slice 6、生产准入。这些均不因本文改变。

### Ownership and tracking (所有权与跟踪)

| 边界 | 建议责任模块 | 所有者 / 批准边界 |
| --- | --- | --- |
| 查询 clue、局部作用域和义务意图 | Explore 查询归一化 | 待指派；不得借开发 rubric 解释查询 |
| 图身份、候选查询和邻接读取 | Explore graph adapter | 待指派；所有读固定在同一 read-view |
| 关系 provenance、义务和 requirement | Explore evidence/closure | 待指派；不得由 renderer 补造图事实 |
| 内部 render model 与 Markdown | Explore delivery/renderer | 待指派；只接收完成的数据模型 |
| rubric 对照与五阶段审计 | evaluation harness | 待指派；独立于生产查询输入 |
| Express 提取/schema/migration | 对应 extraction/graph 模块 | 另行评审，不与查询修复混为一个切片 |
| 性能基线、回退和 Human 决策 | 现有合同治理 | Human；不得由实现者自行重定基线 |

## Problem and goals

### 用户问题与当前基线 (baseline)

开发任务需要回答具体代码机制，并得到真实、可定位、能支持语义断言的源码证据。
当前观察到的主要断裂是：

```text
Indexed(target) = true
AnchorsFor(query, target) = empty
ObligationsFor(query, target) = empty
```

五固定 commit 独立评审中，31 个固定符号有 27 个精确名称索引候选；完整 Prompt 和
question-only 两臂均为固定 definition obligations = 0、固定 `req-def-*` returned =
0，五份回答均未材料化固定方法源码。五题均为 `answer/partial`，但这不能证明目标
义务已完整登记后诚实降级。

Evidence: [五固定 commit 独立评审](../../.workbuddy/agent-eval/2026-11-19-universal-five-fixed-development-matrix/independent-review.md)、[独立重算](../../.workbuddy/agent-eval/2026-11-19-universal-five-fixed-development-matrix/independent-audit.json)、[通用 Explore 合同](../contracts/universal-structural-explore-v1.md)。

### 已观察事实与尚未证明的事项

| 类型 | 内容 |
| --- | --- |
| Observed | 前 8 个 clue 被公共前缀宽泛 token 占满；去掉公共前缀仍未命中固定符号 |
| Observed | `container` 当前被填为 `node.filePath`，不是已验证的 receiver/container |
| Observed | 当前义务把机制关键词角色扩散到所有锚点 |
| Observed | 关系构造未填 `EvidenceRelation.site`，provenance 只保留 origin |
| Observed | 当前若干图读取使用完整 `.all()`；保留上限不自动约束 DB 行数或内存 |
| Observed | Express 四个固定源码目标缺精确或 `app.<name>` 索引身份 |
| Observed (A0) | Flask 7 个、Django 3 个固定方法候选无出边；不是整个五仓都缺调用边 |
| Observed (A0) | 19,942 条真实转换关系全部无 site/provenance source/resolver/registeredAt |
| Observed (A0) | 原始固定文件 incident edges 2,237 条均有 usable line，但转换没有归一化为 site |
| Observed (A0) | 前四仓邻接累计返回 8,193/8,194/8,214/8,235 行，均越过 8,192 后才停止 |
| Observed (A0) | 所有固定候选 signature 均不可用；Spring `getPet` 有三个 overload |
| Observed (A0) | 当前 snapshot 只有 backend/journalMode/dbSizeBytes 逻辑指纹，不是 SQLite 事务 |
| Unknown | 修复提取和锚点后，五题全部必要关系是否已有足够图事实及 source-site |
| Unknown | 新身份提取/规范化能否提供完整 receiver、参数和 overload 身份 |
| Unknown | 新义务解释器能否不靠 rubric 正确关联全部自然语言机制语义 |

Unknown 必须保持为待验证状态，不能转写为“没有节点/边/源码/性能问题”。
`Node.name` 的实际形态必须按语言、提取路径和真实索引候选核实；不得一概假定为
bare name，也不得一概假定为 qualified name。`Node.qualifiedName` 也不能未经规范化
就等同于 `SymbolIdentity.container + name`。

### 失败阶段边界

| 场景 | 阶段 | 不允许的误判 |
| --- | --- | --- |
| 源码存在，索引没有目标身份 | 提取 / 索引身份 | 用查询 workaround 冒充索引修复 |
| clue 未扫描、未查询或被截断 | 候选发现 | 报告 checked-empty 或没有目标 |
| 候选存在，但身份未解析或有歧义 | 身份绑定 | 按返回顺序选唯一节点 |
| 目标义务存在，关系方向/site 不足 | 图闭包 / 图语义 | 把边存在当成调用事实有源码支持 |
| requirement 已选，源码未读取/返回 | 材料化 | 声称目标曾进入材料化但没有证据 |
| 证据已读，因分配未交付 | 输出预算 | 把 `partial` 或没有 text-cut 当通过 |
| 生产 claim 无支持或评审映射空转 | 渲染 / 验收 | 把空 claims 数组当作全部通过 |

Express 的 `getrouter`、`handle`、`use`、`mounted_app` 同时涉及提取身份缺失，
必须独立诊断 getter、prototype assignment 和 nested callback，不预期查询修复能解决。
图、索引或 schema 变更需要独立迁移、兼容和 Agent-Sufficiency 边界评审。

### Goals (目标)

1. 任何已扫描 clue 都能区分 `matched / checked-empty / ambiguous / truncated /
   unexamined / failed`；普通词不能抢占后置显式符号。
2. 身份解析保留 receiver/container、文件位置、参数/arity/overload 和候选集合，
   不用字符串顺序伪造唯一目标。
3. 义务绑定目标集合、语义角色、关系方向和来源 clue；未绑定目标也留下可审计 residual。
4. 图关系到 source atom 的路径保留方向、site、origin/resolver/candidate provenance。
5. 每个生产 semantic claim 可追溯到 requirement/relation；评审期望逐项非空判定。
6. 预算约束真实扫描、DB 返回行、内存中的候选和访问工作，而不是只限制最终保留数。
7. 同一通用算法通过五仓逐题硬门、强制负例、真实 adapter、性能及确定性验证。

### Non-goals (非目标)

- 不通过提高 top-K、文件数、搜索上限或输出预算代替语义修复。
- 不按 Flask、Django、Express、Gin、Spring 或任务 ID 写查询特判。
- 不注入 rubric、SOURCE_ANCHORS、预期文件/符号或评测答案。
- 不把回答中出现目标文件名视为定义、关系和语义义务均满足。
- 不借本文修改合同、默认组合、生产开关或 Human 冻结预算。
- 不承诺“五题通过”等于产品正确性、独立 Agent 价值或生产准入。

### Assumptions and constraints (假设与约束)

- 所有图与源码读取绑定同一 `SnapshotIdentity`；失效返回 `snapshot-lost`，不能透明重连。
- 同步 SQLite 工作必须有界，不能宣称可在语句中途取消。
- 任何 schema/身份迁移必须保留版本边界，旧快照不能静默按新语义解释。
- 默认 CLI/MCP 与 legacy 组合保持不变；新内部字段不自动成为 ToolResult/metadata。
- 评审 oracle 只能进入 evaluation harness，不能流入生产查询、图查询或义务生成。

## Design

### Alternatives considered (备选方案与取舍)

| Alternative | 取舍 | 决策 |
| --- | --- | --- |
| 只增大 clue/top-K/文件/输出预算 | 改动小，但隐藏漏检、误命中及无界读取，无法修复身份 | 拒绝作为修复；只允许独立预算实验诊断 |
| 只删除公共前缀 | question-only 仍全失败，未处理普通词、身份和义务 | 拒绝 |
| 按仓库/框架名称编写锚点规则 | 短期可能命中固定题，违反通用合同且不可迁移 | 拒绝 |
| 仅在现有 `container` 上增加过滤 | 该字段实际是文件路径，会把文件上下文误当 receiver | 拒绝 |
| 先全库模糊搜索，再靠排名选目标 | DB/CPU 工作不受控，排名不能替代身份或歧义 | 拒绝 |
| 直接让生产输出 rubric 哈希 ID | 把开发 oracle 耦合进生产，且不能证明语义等价 | 拒绝 |
| **两阶段有界发现 + 显式身份/义务/证据模型** | 需要接口与测试改造，但能定位失败、保留歧义并约束实际工作 | 方向保留；A0 已 BLOCKED，先 P0-P3 再 A0-R |

### 总体控制流

```text
原始查询 (仅用户输入)
  -> 全量有界轻量扫描与 clue 分类
  -> 有界候选读取 + 每个 clue 的检查状态
  -> 局部作用域与身份解析 (单目标 / 多目标 / 歧义 / 未解析)
  -> 义务意图与目标绑定 (角色 + 方向 + 来源 clue)
  -> 固定 read-view 的有界扩展
  -> 方向正确的关系及完整 provenance/site
  -> obligation -> requirement -> source atom
  -> 内部 render model -> claims + Markdown
                              |
固定 rubric (仅评审侧) -> EvaluationExploreProjection -> 五阶段审计
```

### 1. 两阶段、全量有界的 clue 发现

阶段 A 在不访问图的情况下扫描整个查询，但限制输入 UTF-8 bytes、扫描字符数、
token 数和保留 clue 数。达到上限时记录未扫描区间或 `unexamined`，不能因只保留了
少量 clue 就声称全查询已检查。具体数值通过跨语言性能证据在实现评审中冻结，不能
逐题调整。

阶段 B 分类为限定名、显式符号、类型、路径、模块/路由、普通概念。优先执行显式
符号/限定名/类型/路径查询；普通概念只作低置信度候选，不能仅凭出现顺序占用显式
符号预算。这里不承诺自然语言概念必然成为锚点。

每类有独立最小检查机会，共享总工作上限；普通词不能挤掉显式符号。若一个高基数
类型或方法集合本身耗尽预算，记录该类 `truncated`，而不是悄悄减少其他类已经承诺的
最小检查机会。全局达到上限时，后续项为 `unexamined`，不是 `checked-empty`。

每个 clue 的诊断至少包括：

```text
clueId / sourceSpan / normalizedText / kind
state: matched | checked-empty | ambiguous | truncated | unexamined | failed
candidateIds / retainedAnchorIds / exclusionReasons
examinedRows / returnedRows / queryCount / bytesRead / nextCursor
```

诊断默认只读、确定性、不包含不必要源码或环境秘密。先落在内部报告和评审投影；
是否加入持久 CLI/MCP 输出另行兼容审批。

### 2. 将身份与文件位置分开

不再把文件路径命名为 receiver/container。建议内部逻辑模型如下；是否复用现有
`SymbolIdentity` 字段由兼容性评审决定，不要求直接增加持久 DB 列：

```text
SymbolIdentity
  nodeId: stable graph identity
  bareName: string
  qualifiedName?: normalized graph qualified name
  semanticContainer?: class / namespace / receiver / module identity
  fileLocation: path + source range
  parameterTypes?: readonly string[]
  arity?: number
  overloadKey?: string
  language: string
  identityCompleteness: complete | partial | unavailable
```

- `fileLocation` 只提供文件上下文，不能冒充 `semanticContainer`。
- `semanticContainer` 优先来自提取事实、稳定的包含/成员关系或已解析的图关系；无法
  取得时标为 unavailable/partial，不用 `filePath` 或 `qualifiedName` 字符串猜测。
- qualified lookup 可先尝试真实 `qualifiedName` 精确查询，再以 bare name 作有界
  fallback；不得通过拼接文件路径制造 qualified identity。
- 参数类型不可得时可使用 arity；两者都不可得则保留 overload 歧义，不按签名文本
  猜测唯一目标。
- 身份相同性必须包含稳定 node identity 和必要的 receiver/signature，而不是只看名称。

匹配优先级是“证据约束强度”，不是任意评分：

1. 查询完整身份与图身份一致；
2. bare name 与已解析的语义 container/receiver 一致；
3. bare name 与明确文件作用域一致，但 receiver 未证明时保留 `partial`；
4. 无上下文 bare name 保留全部有界合法候选；
5. 普通概念不得被标为精确符号匹配。

### 3. 分离 clue 的局部作用域与关联，禁止笛卡尔拼接

真实 Flask Prompt 并不总包含字面 `AppContext.push`，例如 container 与 `push` 分散在
自然语言句子中。因此解析器输入不是 rubric 的 `AppContext.push`，而是原始查询的
clue、span 和局部上下文。

建议引入 `ClueScope`：按句子、限定从句、并列结构和明确的指代关系记录候选关联。
仅在以下条件至少一项成立时关联 container/type 与 member clue：

- 同一明确的限定名或成员表达式；
- 同一局部语义短语中存在可验证的修饰/所属关系；
- 前文唯一且未歧义的 container 被明确指代；
- 文件/模块上下文明确且身份关系经图事实验证。

关联结果必须是 `bound / ambiguous / unbound`，保留来源 span 和原因。不得将所有类型
与所有方法做笛卡尔积；无法建立关联时，member 可保留为独立歧义候选，同时产生
`query-interpretation` residual。禁止借预期 receiver、文件或 rubric 补足关联。

### 4. 用绑定状态表达锚点，不用空集合掩盖失败

```text
AnchorBinding
  clueIds: non-empty source clue set
  state: resolved | ambiguous | unresolved | deferred
  candidates: bounded CandidateIdentity[]
  selectedNodeId?: exactly one only when resolved and unique
  reason?: no-match | receiver-mismatch | overload-ambiguous |
           candidate-truncated | unexamined | graph-failed
```

- `resolved`：恰好一个满足已声明约束的节点。
- `ambiguous`：多个合法候选，全部保留；不得任意选一个来生成唯一义务。
- `unresolved`：已执行必要检查但没有可绑定目标；区分 no-match 与身份约束不满足。
- `deferred`：查询/候选未检查或图读取失败；不能报告 checked-empty。
- 目标未命中时也可以存在“待绑定义务意图”，所以
  `ObligationsFor(query,target)=empty` 不再靠隐含 targetNodeId 才能诊断。

### 5. 义务绑定目标、角色、方向和来源，不从 ID 反解节点

建议以结构化 `ObligationBinding` 替代从 `ob-def-<nodeId>` 等 ID 反解目标。它可以作为
`QueryObligation` 的内部关联对象，而不是立即修改公开合同：

```text
ObligationBinding
  subject: AnchorBinding reference
  role: EvidenceRole
  relation?: {
    semantics: RelationSemantics
    direction: incoming | outgoing | either
    counterpart?: AnchorBinding reference
  }
  sourceClueIds: query evidence for this interpretation
  status: bound | ambiguous | unbound | deferred
```

`source`/`target` 方向必须按图的原始边定义解释：

- “谁调用目标”通常需要 `incoming` 到目标的 direct-call；
- “目标调用谁”通常需要 `outgoing`；
- 两者都在问题中要求时，建立两个独立义务；
- `either` 只能用于确实不区分方向的查询，不能默认用于 invocation-site；
- definition 不伪造调用方向，registration/scheduling 也不能借 direct-call 代替。

多目标查询为每个目标或明确目标组建立义务。共享路径上的 requirement 可以复用 source
atom，但必须通过 `obligationIds` 显式关联所有受益者，不能用单一 `sourceRequirement`
字段表达反向关系。未绑定/歧义/延迟义务保留 `query-interpretation`、`search-limit`
或相应图 gap；不得静默丢弃，也不得把全部机制词复制给所有锚点。

机制词只在其来源 scope 与目标绑定成功后生成目标角色义务。无法关联时生成 unbound
义务意图及 gap，不生成图路径。自然语言角色绑定必须使用通用语法/scope 证据，不能
换成另一套全局关键词规则。

### 6. 先补齐关系 site/provenance，再闭包义务

A0 已使用真实 Python、JavaScript、Go、Java 固定快照检查该映射，结果为 **BLOCKED**：
原始边位置输入存在，但真实 `expandFromAnchors()` 的 19,942 条转换关系全部没有
`site`、`provenance.source`、`resolver`、`registeredAt`。因此以下为必须重新验证的
目标映射，不是当前已经具备的能力：

```text
Edge.source / target / kind
Edge.line / column / metadata
  -> EvidenceRelation.sourceNodeId / targetNodeId / semantics
  -> EvidenceRelation.site
  -> EdgeProvenance.origin / resolver / synthesizedBy
  -> registeredAt / source / candidates
```

- `composeRelationId` 应使用规范化 site 和候选身份，避免不同调用点碰撞或 last-write-wins。
- `site` 必须来自真实边位置/元数据及同一图中可定位的源码，不得用定义节点位置冒充。
- 缺 site 的边可保留为 graph assertion，但对应 source requirement 必须 degraded/omitted，
  并带 `graph-semantics-blocker`；不能闭合要求调用点源码的义务。
- 缺 provenance 保持未提供，不能提升为 observed；inferred/ambiguous 不得渲染成确定执行。
- 关系方向、site、certainty 和 residuals 必须同时进入 requirement 与 claim 校验。
- A0 已证明部分固定目标所需关系在图中没有出边：Flask 7 个固定方法全部无出边，
  Django 的 `MiddlewareMixin.__call__`、`CsrfViewMiddleware.process_view/process_response`
  也无出边。对应问题登记为独立图提取/解析 blocker，不再归为单纯查询问题。
- 该事实不能外推成“所有固定节点或所有语言都缺调用边”：Django、Gin、Spring 和
  Express 的部分已索引候选有真实 `calls` 边。必须逐目标验证图事实和 source-site。

### 7. requirement、source atom 与 claim 的前向/反向链

使用现有 `EvidenceRequirement.obligationIds`、`relationId`、`source`、`atomId` 表达
前向关系；义务只保存 requirement ID 引用，不新增含混的 `sourceRequirement` 字段。
每个阶段均验证引用目标确实存在，空引用、悬空引用和循环映射均为审计失败。

内部生产 render model 必须包含实际生成的 semantic claims，而不只是 `RenderedClaim`
类型声明。每项 claim 至少记录稳定 ID、规范化语义、modality、requirementIds、
relationIds 和对应的渲染单元；Markdown 只是该模型的一种 projection。

renderer 不访问图、文件系统、环境或时钟，也不能重新选择证据。任何无法链接证据的
确定性机制断言必须删除或降级，并在开发验收中失败；不能仅靠缺省空数组满足检查。

### 8. 生产 render model、评审 projection、transport 三者分离

```text
ProductionExploreResult / internal render model
  - 由真实运行产生 obligations / requirements / relations / atoms / claims
  - 不知道 rubric，不接受 expected files/symbols

EvaluationExploreProjection (只读、evaluation-only)
  - 输入：生产结果 + 固定 rubric + snapshot identity
  - 输出：逐 expectation 的映射、未匹配原因和 forbidden-claim 结果
  - 不反向修改查询、义务、图或渲染

CLI/MCP ToolResult / metadata
  - 默认不变；新增公开字段需独立 additive compatibility review
```

每个 rubric atomic expectation 必须是下列之一：`matched / unmatched / ambiguous /
not-applicable`。`not-applicable` 需 Human 批准的固定理由，不能由实现者用来跳过失败。
空 claims、空 requirements、空 expectations、无法映射的生产 ID 均为 `audit-invalid`，
不是 pass。synthetic claims 只能测试 harness，不得充当生产事实。

## Metrics and experiments

以下 baseline、unit、method、target/threshold 均为开发验收口径；不能用宏平均隐藏单题
失败。性能使用已注册九次重复、median 及对应平台基线，Windows 数字不得与 Linux 基线
直接比较。绝对 p95/RSS 门槛在没有注册基线前只作诊断，不发明硬门。

| 指标 | Baseline | Unit / method | Target / threshold | Owner / 解锁决策 |
| --- | --- | --- | --- | --- |
| 五固定任务开发矩阵 | 当前 0/5 通过 | task；每题固定 commit + 完整 Prompt，逐任务判定 | 5/5；任一失败整体 FAIL | Human + evaluation owner；是否进入后续验收 |
| 固定 definition 证据 | full/question-only 均 0 returned | 固定符号计数；真实 ledger 双口径复算 | 每个必要义务都有正确 returned/degraded 解释；不能用降级冒充通过 | evidence owner；锚点修复是否有效 |
| 五阶段语义审计 | 当前未闭环 | expectation；rubric -> obligation -> requirement -> atom -> claim | 100% 逐项非空判定，0 audit-invalid，0 未解释 required omission | evaluation owner；是否可称完整审计 |
| 身份与方向负例 | A0：固定候选 signature=0/29；Spring `getPet` 三个 overload | fixture；正确/错误 receiver、overload、方向分别断言 | 所有负例 forbidden claims = 0，目标不错误闭合 | graph/closure owner；是否可合入语义变更 |
| 搜索实际工作 | A0：前四仓实际累计邻接返回越过 8,192 后停止 | rows/bytes/nodes；instrumented DB adapter 记录实际值 | 不超过经评审冻结的各类 ceiling；cap+1 必现 truncation | adapter owner；是否满足有界读取 |
| Explore 架构红线 | 注册同平台九次 median | 百分比；(new-baseline)/baseline | `explore <=20%` | performance owner + Human；性能是否通过 |
| indexing 架构红线 | 注册同平台九次 median | 百分比；同一 frozen corpus/method | `indexing <=15%` | performance owner + Human；索引变化是否通过 |
| 冷/热 p95、峰值 RSS、DB rows/bytes | 保留原始九次样本和环境 | ms/MiB/count；同机同快照诊断 | 未注册前无新绝对硬门；异常必须解释，不得隐瞒 | performance owner；是否需新增注册实验 |

A0 已在不修改五题 Prompt、预算或数据库的前提下，使用真实五仓 fixed-commit 快照执行。
结果未通过；其 19,942 条转换关系、逐候选邻接、返回行计数和 snapshot 观察见
[A0 报告](../../.workbuddy/agent-eval/2026-11-19-query-evidence-a0/a0-report.md)。这些
计数是 JS 返回行观察，不是 SQLite 内部扫描、CPU 或 peak RSS 证明；五库 size/mtime 未变
只证明本次只读执行，不证明并发 read-view 正确性。

后续先完成独立图提取/解析、关系归一化、真实有界读取和 read-view 前置切片，再重新评审
A0。此后才能考虑 B/C 语义实现和五仓复验。每次语义变更都完整运行五题，而非调到单题通过。

## Rollout, recovery, and lifecycle

### 切片、rollout 与所有权

| 切片 | 范围 | 必须退出的证据 | 决策状态 |
| --- | --- | --- | --- |
| A0. 可行性前置 | 多语言身份事实、relation site/provenance、固定 read-view、真实有界读取 | 已知字段可映射或明确 blocker；DB 实际读取受 cap；失败不被报为 no-evidence | **已执行、BLOCKED**；不进入 B/C |
| P0. 图提取与身份前置 | 固定 Python 调用关系、跨语言 receiver、参数/arity/overload；Express 另见 D | 明确源码→节点/边的缺口；逐目标真实边存在；无法消歧则诚实保留，不能伪造身份 | 待独立授权；解锁 A0 复审，不直接解锁 B/C |
| P1. 关系归一化 | Edge→EvidenceRelation 的 site/provenance/方向及复合 ID | 真实边位置转为同 read-view source site；19,942 条零 site 的基线被消除；无调用点碰撞 | 待独立授权；解锁 A0 复审，不直接解锁 C |
| P2. 真实有界读取 | DB 层 limit/cursor、稳定排序、诊断与 cap/cap+1 | 实际返回行/字节/内存候选受冻结 cap；truncated 不写成 checked-empty | 待独立授权；解锁 A0 复审，不直接解锁 B |
| P3. 固定 read-view | SQLite read transaction 所有权和生命周期 | 所有图/源码读取同事务；same-size 修改、reindex/reopen、关闭/失效路径通过 | 待独立授权；解锁 A0 复审 |
| A0-R. 前置复审 | 重跑真实身份、关系、读取和 read-view 验证 | 四项 blocker 均有独立证据；不得以部分可行冒充整体通过 | Human 决定是否允许进入 A/B/C |
| A. 诊断与最小复现 | clue 状态、候选排除、工作量、未检查项 | 能确定目标在哪一步消失；快速、确定、真实 | 单独评审 |
| B. 候选与身份 | 两阶段发现、scope、container、overload、歧义 | 跨语言正/负例通过，无类型×方法膨胀，无普通词抢占 | 单独评审 |
| C. 义务与图证据 | 目标/角色/方向绑定，site/provenance、requirement 链 | 错误锚点不继承角色；未绑定/缺失 site 有 residual；反向边不能误闭合 | 单独评审 |
| D. Express 提取 | getter、prototype、nested callback 稳定身份 | 固定源码产生正确节点；schema/migration 独立通过 | 可与 A/B/C 并行诊断，不混验收 |
| E. 审计与全矩阵 | 生产 claims、独立 projection、负例、新鲜度、性能 | 完整五阶段非空审计，五题无掩盖通过，注册性能通过 | 开发门；不是生产准入 |

每个切片单独分支、评审和回退，不自动启动 Agent A/B、DES、pilot、Slice 6 或默认切换。
诊断接口优先保持内部/evaluation-only。长期规范若获批准，应另行提炼到合同或 ADR；
本文件不会自动升级为长期设计权威。

### Rollback / recovery (回退与恢复)

- 任一错误 receiver/overload、反向调用误闭合、必需证据丢失、非预期 `complete`、
  snapshot 串读、真实读取超 cap 或性能超红线：停止后续切片并回退该语义提交。
- 回退通过还原独立语义变更实现，保留诊断/审计证据；不得通过提高预算、放宽断言、
  修改基线或隐藏 residual 制造绿结果。
- schema/索引变化需独立可逆迁移与版本检查；旧 read-view 不以新语义继续读取。
- 出现数据替换或 snapshot 失效时返回 `snapshot-lost`，不得透明重连或降级成空结果。
- 默认 legacy 未改变，因此 universal 实验回退不应要求用户迁移输出；若公开接口曾
  获批变更，则按该兼容评审执行 deprecation，而非直接删除字段。

### 生命周期与维护

固定 fixture、oracle 和负例需要版本化 owner；源码 commit、查询、预期语义、哈希和
禁用断言必须一起更新，但修改 oracle 不能用于掩盖产品回归。开发题之后不得重新命名
为 unseen holdout。内部诊断只在必要时保留，避免无限积累两套证据政策。

## Principle considerations

### Performance (性能)

两阶段扫描仍须有输入字符/token 上限；候选与邻接查询采用 DB 层 limit/cursor、稳定
排序及实际行计数。峰值候选、返回行、访问节点、邻接行、字节和 p95/RSS 均保留诊断。
不得先把完整表/邻接数组读入内存再截断。更大候选集合与更强身份校验存在延迟/内存
取舍，因此以九次 median 红线和原始样本共同验收，而不是宣称零成本。

### Simplicity and accessibility (简洁性与可访问性)

对 CLI/MCP 用户 **no material impact**：默认输出、legacy 组合和无障碍交互不变，新增
诊断留在内部/评审侧。对维护者增加少量明确概念 (clue 状态、binding、relation
方向)，换取可解释失败；不在每个 transport 重复实现政策。

### Security and privacy (安全与隐私)

不执行查询或模型生成的代码，不引入凭据或联网步骤。查询和源码属于潜在敏感输入：
诊断只保存必要 clue、稳定 ID、位置和有界计数，避免环境秘密及不必要全文；评审产物
访问与保留遵循现有仓库边界。源码读取仍 root-confined，快照失效/变化不可静默降级。

## Testing and validation

### 强制 scenario / fixture 矩阵

| 类别 | 可复现场景与预期观察 | 失败判据 |
| --- | --- | --- |
| clue 与预算 | 完整/去前缀 Prompt、cap/cap+1、全局上限、未检查 clue | 显式符号被普通词抢占；truncated 被写成 checked-empty |
| 身份 | 同名不同 receiver/container、正确/错误 overload、缺失参数信息 | 选择错误目标；仅凭文件路径或索引顺序伪造唯一身份 |
| 自然语言 scope | container 与 method 分散、并列多目标、指代不明 | 类型×方法膨胀；未解析关联被静默绑定 |
| 关系方向 | incoming/outgoing、交换 source/target、多目标共享路径 | 反向调用满足原义务；共享 atom 丢失任一 obligation 链接 |
| 图证据 | 缺 relation、缺 site、缺 provenance、ambiguous/inferred residual | 无源码支持却满足 invocation/registration/condition 等义务 |
| 终点与失败 | nonexistent endpoint、外部 terminal、无本地实现、图失败 | 外部终点被当本地实现；异常成为 answered/complete/no-evidence |
| 预算与渲染 | 必要证据被输出预算排除、旧 ceiling 超限、精确 UTF-8 边界 | `complete`；无 text-cut 即判 pass；claim 无证据 |
| 审计防空转 | 空 claims/requirements、悬空 ID、unmatched expectation、空 oracle | 任一得到 pass；synthetic side-channel 替代生产事实 |
| 快照与新鲜度 | 固定 SQLite read-view、reindex/reopen、source changed/unreadable | 跨代读取；snapshot-lost 被当空结果 |
| 跨平台与确定性 | Windows 分隔符、非 ASCII 源码、重复运行、不同 batch/cache 顺序 | 输出非确定、身份随路径/返回顺序改变 |

真实 adapter fixture 至少覆盖 Python、JavaScript、Go、Java，并检查 node/edge/
provenance mapping、composite relation identity、batch reads、content hash 和单
read-view ownership。取消在 port/phase/batch 边界验证；同步 SQLite 不宣称中途可取消。

### 分层验收

```text
clue 状态
  -> anchor binding / ambiguity
  -> obligation subject / role / direction
  -> requirement / relation / provenance / site
  -> actual source atom
  -> production rendered claim
  -> independent rubric projection
```

每层都有单独失败，不允许下游“有文件”“有文字”“partial”覆盖上游失败。五固定
commit 完整矩阵、固定负例、新鲜度、真实 adapter、性能及确定性必须在稳定代码上重跑。
每个测试记录 fixture ID、输入、预期结构化结果、forbidden claims、owner 和决策。

## Open decisions

| Question / decision | Evidence needed | Owner | Due / exit condition |
| --- | --- | --- | --- |
| 现有各语言图事实能否提供 semanticContainer 和 overload 身份？ | **A0 已回答：container 仅部分可恢复；全部固定候选无 signature，Spring 三 overload 无法按参数消歧；Go contains 父级是文件** | extraction/graph owner (待指派) | P0 独立提取/规范化评审；不得直接进入 B |
| 自然语言 scope 的通用关联是否足够且不过度绑定？ | 分散 clue、并列、歧义、无指代 fixture | query owner (待指派) | B/C 设计批准前；失败则保留 unbound gap |
| 所有目标关系是否已有真实 site/provenance？ | **A0 已回答：部分目标缺出边，19,942 条转换关系全部无 site/provenance source** | graph owner (待指派) | P0/P1 完成并复审；不足继续登记 graph blocker，不进入 C |
| 诊断字段哪些应持久化到内部报告？ | 包大小、隐私、兼容性与维护成本 | application owner (待指派) | A 切片评审；**non-blocking** |
| EvaluationExploreProjection 的最终接口与所有者？ | 非空逐项映射及生产独立性验证 | evaluation owner (待指派) | E 前；**blocking** |
| 新扫描/查询/游标 ceilings 的具体数值？ | 跨语言 cap/cap+1 与九次性能样本 | performance owner + Human | 实现前冻结；不得逐题调整 |
| Express 是否需提取/schema 迁移？ | A0 已确认 4/5 固定符号缺索引身份；仍需 getter/prototype/callback 最小复现 | extraction owner + Human | D 独立批准；不得由查询切片夹带 |
| 当前 fingerprint 如何升级为真实 SQLite read-view？ | A0 实现核查证明只有 backend/journalMode/dbSizeBytes，未开事务；需要事务与失效路径设计 | snapshot/adapter owner + Human | P3 独立批准；同大小原地修改不得继续被 fingerprint 假定可检测 |
| 各前置切片完成后能否进入 B/C？ | A0-R 真实复验、cap/cap+1、关系方向和固定 read-view 证据 | Human + extraction/graph/adapter owner | 前置切片完成不等于自动授权；A0-R 通过后另行决定 |

## Review record

| 日期 | Reviewer / concern | Response / decision | Remaining risk |
| --- | --- | --- | --- |
| 2026-11-19 | 技术评审：container 实际为文件路径 | 分离 fileLocation 与 semanticContainer；A0 验证真实图事实 | 某些语言可能需独立提取迁移，**blocking** |
| 2026-11-19 | 真实 Prompt 分散表达 container/method | 增加 ClueScope 和 bound/ambiguous/unbound，禁止笛卡尔积 | 通用自然语言关联仍需 fixture 证明，**blocking** |
| 2026-11-19 | targetNodeId 等四字段不足且职责重叠 | 使用 AnchorBinding/ObligationBinding、候选集合和关系方向；不从 ID 反解 | 接口命名可在实现评审定，语义验证 **blocking** |
| 2026-11-19 | relation site/provenance 未闭合 | A0 前置归一化验证；缺 site 不得满足源码义务 | A0 已证实部分目标关系缺失、转换无 site；P0/P1 **blocking** |
| 2026-11-19 | 保留上限不限制 DB/CPU/内存 | DB 层 limit/cursor、稳定顺序、实际行/字节诊断、cap+1 测试 | 新查询计划与性能仍需验证，**blocking** |
| 2026-11-19 | 生产 claims 与评审 projection 未闭环 | 三边界分离，逐 expectation 非空判定，audit-invalid 防空转 | 需独立 harness owner，**blocking** |
| 2026-11-19 | `partial` 被过度概括为正确 fail-closed | 区分目标义务完整降级与目标发现失败；负例禁止意外 complete | 状态派生需结构测试，**blocking** |
| 2026-11-19 | 负例、性能、快照和回退未完整纳入 | 增加强制矩阵、注册平台九次 median、切片停止/回退条件 | 实施证据尚不存在，不能 `approve` |
| 2026-11-19 | `Node.name` 形态与性能平台存在冲突意见 | 不采纳一概 bare-name 推断；按真实节点核实；性能不跨平台比较 | A0 证实 Python/Go 多数固定方法名带 receiver、Java 为 bare name；overload 参数身份仍 **blocking** |
| 2026-11-19 | A0 真实五仓只读可行性验证 | **BLOCKED**：身份仅部分可恢复；部分固定 Python 方法无出边；19,942 条转换关系无 site/provenance source；读取与 read-view 边界未成立 | 先完成 P0-P3 并 A0-R 复审；不进入 B/C，证据见 A0 报告 |

### Short-read acceptance (短读结论)

- 当前 Decision: **revise**；不是实施或生产批准。
- **blocking**：A0 已执行且未通过；P0 图提取/身份、P1 关系归一化、P2 有界读取、
  P3 固定 read-view 均未实施；B/C 语义验证、E 非空审计与性能证据也未完成。
- **non-blocking**：诊断字段的最终持久化和具体接口命名。
- 下一动作：Human 指派 extraction/graph/adapter/snapshot owner，并单独授权必要前置
  切片；完成后进行 A0-R，不自动进入 B/C。实测阈值、限制和逐项判定见 A0 报告。
- 本文档修订只完成设计回应和 A0 结果回写，不改变五仓 FAIL，不宣称修复已实施或确定有效。

## 禁止的捷径 (持续有效)

- 把 rubric、固定源码路径或 SOURCE_ANCHORS 注入生产查询；
- 按仓库、框架或任务 ID 写查询特判；
- 仅提高 top-K、文件数、搜索上限或输出预算；
- 只删除公共前缀便宣称问题解决；
- 把 `answer/partial`、`searchExhausted` 或无 text-cut 当作通过；
- 把目标文件/名称在最终文本中出现当作义务、关系和语义均满足；
- 以 fixture synthetic claims、空 claims 或空 expectation 映射替代生产事实；
- 未经独立 Agent 产品价值和 Human 准入改变默认 legacy 生产组合。
