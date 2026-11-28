# WeFinance 架构与治理记录

## 运行边界

2026-11-28 以 c4430a6 为治理基线。自托管 Web 把收据、结构化文件和手工输入转为交易，复用这批交易做洞察、异常反馈、经营分析、问答和投资建议。Anna 商店版由静态页面、宿主存储和三个分别打包的工具组成。两端独立安装。

| 调用端 | 直接依赖与所有权 |
| --- | --- |
| app.py | 注册五个业务页面及旧首页，管理导航、语言、预算输入、导出与清空确认。会话恢复与异常刷新委托给 utils/session。 |
| pages/bill_upload | 文件分流、导入结果和手工输入。图片和 PDF 交给 OCRService，结构化输入产出同一 Transaction。 |
| pages/spending_insights、business_profile | analysis 提供分类、商户、时间序列和异常报告。洞察页面按交易、白名单、阈值和语言缓存数据。 |
| pages/advisor_chat | session 提供账本、历史、预算及缓存键。ChatManager 顺序尝试本地查询、LangChain 工具和模型响应。 |
| pages/investment_recs | 界面保存问卷，RecommendationService 负责风险、配置比例、财务画像和建议。模型引导归服务，作答中的问卷快照归当前会话。 |
| modules/analysis | pandas 和 NumPy 做数值分析；可选叙述由 services/insight_narratives 调用模型，数值仍由分析模块计算。 |
| services/ocr_service、vision_ocr_service | 前者负责文件上限、PDF 分页、按文件聚合与兼容入口；后者负责模型调用、纠错、校验和交易 ID。 |
| models/entities、utils/transactions | Pydantic 定义交易、明细、洞察、建议和 OCR 结果；交易 ID 纳入来源及行号，允许保留相同金额的多行。 |
| utils/design_system、ui_components、i18n | 设计令牌和布局、业务卡片、双语字典有独立职责。展示用分类翻译保留原始入账分类。 |
| Anna bundle | app.js 管理宿主调用、表单和渲染；budget.mjs 计算按最近账月主币种展示的概览。 |
| Anna executas | OCR 使用宿主会话处理图像，问答走采样，推荐使用结构化采样和收入信息。各二进制通过标准输入输出交换消息，归独立审核流程。 |
| 开发与交付 | requirements.txt 定义 Web 运行依赖，environment.yml 引用它并提供 Python 和测试工具。tests.yml 安装声明依赖、检查适配器、运行 pytest、核心覆盖率、Ruff、预算和工具协议检查。build-executa-binaries.yml 构建独立工具。scripts 提供 OCR 与二进制验收；tools、assets、hackathon、说明文档服务演示和交付。 |

### 运行依赖图

箭头从调用方指向被调用方。Web 使用进程环境配置和单个 JSON 账本，Anna 使用宿主提供的存储、权限和工具。

```mermaid
flowchart LR
    Web["Streamlit 入口与五个页面"] --> Session["会话与异常反馈"]
    Web --> Import["结构化导入 / OCR"]
    Web --> Chat["顾问问答"]
    Web --> Insights["洞察与经营分析"]
    Web --> Rec["投资评估与推荐"]
    Chat --> Ledger["交易模型与账本查询"]
    Insights --> Ledger
    Rec --> Ledger
    Session --> Insights
    Session --> File["JSON 文件存储"]
    Import --> Vision["Vision 模型"]
    Insights --> Narr["分析叙述适配器"]
    Chat --> Agent["LangChain 工具及文本模型"]
    Anna["Anna 页面"] --> Budget["分币种预算与概览"]
    Anna --> Host["宿主 SDK 与存储"]
    Host --> Tools["OCR、问答、推荐三个独立 Executa"]
```

<details>
<summary>自托管入口的直接本地导入明细</summary>

| Python 调用方 | 直接本地依赖 |
| --- | --- |
| `app` | `pages.advisor_chat`、`pages.bill_upload`、`pages.business_profile`、`pages.investment_recs`、`pages.spending_insights`、`utils.design_system`、`utils.i18n`、`utils.session`、`utils.storage`、`utils.ui_components` |
| `modules.analysis` | `models.entities`、`modules.ledger`、`services.insight_narratives`、`utils.i18n` |
| `modules.bill_import` | `models.entities`、`utils.i18n`、`utils.transactions` |
| `modules.chat_manager` | `models.entities`、`modules.ledger`、`services.langchain_agent`、`utils.i18n`、`utils.model_config` |
| `modules.ledger` | `models.entities` |
| `pages.advisor_chat` | `modules.chat_manager`、`modules.ledger`、`utils.session`、`utils.ui_components` |
| `pages.bill_upload` | `models.entities`、`modules.analysis`、`modules.bill_import`、`services.ocr_service`、`utils.error_handling`、`utils.session`、`utils.transactions`、`utils.ui_components` |
| `pages.business_profile` | `modules.analysis`、`utils.session`、`utils.ui_components` |
| `pages.investment_recs` | `models.entities`、`services.recommendation_service`、`utils.session`、`utils.ui_components` |
| `pages.spending_insights` | `models.entities`、`modules.analysis`、`utils.session`、`utils.ui_components` |
| `services.insight_narratives` | `utils.error_handling`、`utils.model_config` |
| `services.langchain_agent` | `models.entities`、`modules.ledger`、`utils.i18n`、`utils.model_config` |
| `services.ocr_service` | `models.entities`、`services.vision_ocr_service`、`utils.error_handling`、`utils.session` |
| `services.recommendation_service` | `models.entities`、`modules.ledger`、`utils.error_handling`、`utils.i18n`、`utils.model_config` |
| `services.vision_ocr_service` | `models.entities`、`utils.error_handling`、`utils.model_config`、`utils.session`、`utils.transactions` |
| `utils.session` | `models.entities`、`modules.analysis`、`utils.i18n`、`utils.storage` |
| `utils.ui_components` | `models.entities`、`utils.design_system`、`utils.session` |
| `models.entities`、`utils.design_system`、`utils.error_handling`、`utils.i18n`、`utils.model_config`、`utils.storage`、`utils.transactions` | 无本地导入 |

仅有外部依赖或无依赖的叶模块列在最后。各包的空入口略去。部署脚本和运行时动态加载不计入此静态图。

</details>

### 按需求定位改动

| 需求 | 实现入口 | 契约与回归位置 |
| --- | --- | --- |
| 增加账单列别名、文件格式 | modules/bill_import 的 `parse_structured_file`、`parse_manual_input` | tests/test_bill_upload_parsing.py 固定旧文件和交易 ID，test_dashboard_flow.py 验证入账。 |
| 更改分类汇总、月份查询或异常检测 | modules/ledger 的 `calculate_category_totals`、`current_month_spent`；modules/analysis 的 `compute_anomaly_report` | test_analysis.py 校验数值和双语结果，test_session_state.py 校验反馈与缓存。 |
| 接入另一种顾问回答或模型响应 | `ChatManager.generate_response` 协调本地查询、代理与文本响应；分析叙述分别进入 `generate_saving_actions` 与 `explain_forecast` | test_chat_manager.py 和 test_langchain_agent.py 固定重试、历史和流式语义。 |
| 更改资产配置、问卷或报告 | `RecommendationService.build_plan` 返回完整评估；`generate_personalized_questions` 和 `generate_detailed_report` 负责模型协议 | test_recommendation_service.py 固定风险键、语言和旧接口形状。 |
| 增加一个应持久保存的 Web 字段 | utils/session 的 `PERSISTED_DEFAULTS` 注册字段，按需补其读写接口；utils/storage 执行文件读写 | test_session_state.py 和 test_storage.py 校验恢复、导出、错误及并发。 |
| 更改 Anna 概览、旧预算迁移或工具契约 | bundle/budget.mjs 的 `spendingOverview`、`migrateBudgets`；各工具以自己的 executa.json 和标准输入输出为界 | check_budget.mjs、工具目录中的 test_local.py 及 test_architecture.py 分别检查预算、运行协议和打包元数据。 |

## 状态所有权与兼容契约

| 数据 | 生命周期、读写方与契约 |
| --- | --- |
| transactions、monthly_budget、chat_history、analysis_summary、product_recommendations | Web 的 session 保存活动副本，utils/storage 使用 wefinance_ 前缀写 JSON。刷新恢复，导出读取已保存的值。交易日期按 ISO 文本往返。 |
| anomaly_flags、anomaly_history、trusted_merchants、anomaly_message | Web 会话内由 session 维护。页面反馈按 transaction_id 关联。阈值、白名单和当前语言影响呈现。 |
| locale、i18n、selected_page、表单和上传临时值 | 页面拥有控件，i18n 管理词典。上传控件的 file_id 对应当前选择的解析结果和已入账标记；投资问卷在同一输入下保留题目和选项。 |
| chat_cache、版本号；仪表板和推荐结果缓存 | 账本或预算写入使聊天缓存失效；页面缓存属于 Streamlit。修改缓存键需要对照其每个业务输入。 |
| Anna transactions、budgets、旧 budget | 宿主存储；Overview、Ask、Recommend 读取页面活动副本。旧单值预算归首次打开概览的币种，已有分币种预算优先。 |
| 模型、身份与权限 | 自托管服务从进程环境读取 API 配置，Vision 和文本有不同缺省模型。Anna 通过 manifest 声明宿主工具和存储权限，各工具在宿主授权下执行。 |

## 基线重复实现与方案取舍

| 项目 | 方案取舍、兼容要求或验收 |
| --- | --- |
| 账单导入 | 将格式探测、列映射、ID、错误翻译收进独立模块，页面保留控件。以伪装成 CSV 的工作簿、缺列、空行、旧 ID 和双语错误验收。 |
| 账本分析 | 抽取顾问共用的交易归一和月度支出；推荐的空分类有单独含义。保留公开分析入口。 |
| Anna 预算 | 直接导入与浏览器共用的预算规则，删除测试中剥离 SDK 和复制源码的逻辑。 |
| 会话恢复与导出 | 基线入口和 session 重复声明持久字段及默认值。保留五个键、旧交易、导出形状及恢复时机。 |
| 模型配置与页面边界 | 收拢环境变量与模型缺省值。保留显式覆盖、延迟构造以及无凭据时各功能的既有行为。 |
| 循环与架构检查 | 模块级静态依赖包含函数内导入；建立 CI 可执行的无环和纯业务边界约束。 |
| 错误、重试与日志 | safe_call 负责超时及降级；聊天的流式重试和部分输出有独立语义；Anna 错误还受宿主协议制约。分别验证。 |
| 待产品确认 | Web 健康卡的累计支出、顾问的自然月支出与 Anna 的最近账月口径不同。跨币种合计、Web 多租户存储或身份隔离均涉及产品与数据边界。 |
| 待独立审核 | 三个 Executa 的消息循环和错误格式相似，但宿主交互和独立二进制打包不同。共享运行库需要先验证独立分发、超时和宿主回包。 |

## 验证进度

基线在隔离目录使用合成账本并阻止网络连接。150 个 Python 测试、Ruff、Anna 预算断言通过。Streamlit AppTest 走过 CSV 上传、消费洞察、顾问消息回写，替代了上传控件与 OCR 客户端构造。线上宿主及真实模型不属于这次基线。

**第一批，结构化导入。** modules/bill_import 负责工作簿探测、文本解析、原始文本和 ID，页面只处理输入、大小限制和呈现。四个页面调用点均已迁移。按实际文件类型延迟创建 OCR 客户端后，纯 CSV 导入可在无模型密钥时完成。复审核对了两种语言的错误、旧 ID 和 Excel 优先识别；页面测试从上传控件返回合成 CSV，核对洞察和顾问回答中的原始分类。

**第二批，交易查询。** modules/ledger 统一模型与字典输入、明细排序、分类及商户合计和当前自然月支出。分析模块继续导出原聚合接口；推荐独有的空分类标签和总体标准差保留在推荐服务。顾问页面复用分类合计。独立复审发现 update_transactions(None) 原可清空账本，已恢复并补回归。语言符号测试现在通过实际构造器读取结果。

**第三批，Anna 概览。** budget.mjs 封装按币种筛选、月份和分类汇总、预算迁移及用量。页面负责宿主存取、表单和显示格式。Node 直接加载与页面相同的模块，移除了改写源码和临时文件。预算断言覆盖同月不同币种、旧预算、零预算和负余额；真实 Anna 宿主未发布验证。

**第四批，会话持久字段。** PERSISTED_DEFAULTS 同时驱动会话默认值、恢复和导出。启动仍在页面初始化前恢复；导出仍返回磁盘中的原始值，给旧交易补齐可选字段仅影响活动副本。旧字符串预算、一次恢复和五个导出字段均有回归断言。Web 页面只负责下载文件的时间戳和呈现。

**第五批，模型配置和投资引导。** ModelConfig 在每次读取时解析三个环境变量。ChatManager、推荐、分析、Vision、LangChain 和 OCR 命令行均已迁移。显式参数仍优先；LangChain 单独构造时的文本模型默认值和详细报告的固定型号保留。引导提示、模型请求和双语降级归入 RecommendationService，页面只负责缓存。独立复审用模拟响应核对了成功路径、模型与 15 秒请求时限。

**第六批，异常检测与反馈。** 首页和洞察读取同一会话检测报告，缓存包含商户、分类、金额、日期、ID、白名单和语言。白名单变更只触发检测，洞察的模型文案缓存独立。确认或标记异常在 session 内一次更新反馈和活动列表。复审复现了同账本重置后活动列表丢失；缓存现在只保存检测结果，反馈每次重新合并，选择性重置也有回归覆盖。

**第七批，JSON 文件存储。** 两个基线失败用例证明，不可序列化的新值会截断旧账本，损坏文件也会被下次保存覆盖。现在先完成 JSON 和 UTF-8 编码，再写原文件；损坏文件保留，读取仍回退到默认值。同一 Streamlit 进程的读、改、写和清空受同一把锁保护，恢复和导出一次读取五个字段。测试覆盖并发线程、坏 JSON、孤立代理码点、只读文件与符号链接。独立复审另核对了硬链接。保留原 inode 及访问控制是选择直接写的原因。跨进程事务和物理写入中断恢复需决定文件与部署契约，未引入额外依赖。

**第八批，架构约束。** tests/test_architecture.py 扫描 app 以及五个 Python 包的普通、函数内和相对导入。它检查本地模块环、核心代码反向导入页面、页面直接调用模型 SDK，以及模型、账本和格式解析模块直接依赖 UI 或存储。静态检查范围不含运行时动态导入。隔离样例验证了合法包重导出通过，真实双模块环和包入口反向导入会失败。tests.yml 沿用 pytest 入口，并增加三个已有的 Anna 本地宿主协议检查。

**第九批，风险等级。** build_plan 在一次评估中返回稳定风险键和本地化显示名。旧 generate 的四字段和 create_plan 的三元组有契约测试。高级页面直接读取风险键；快速模式保留原控件值，按译文字典精确映射，既有热更新会话可继续使用。不同风险等级或新一轮评估不会误用上一次模型分配。复审核对两种语言和原控件选择。

**第十批，双语账单摘要和界面。** 手工替换与文件追加各自保留原入账语义，入账后使用同一函数按当前语言保存摘要。健康卡标签、状态和个性化顾问问题由 locales 提供。复审从 Web 入口分别导入合成 CSV，确认中英文摘要币种展示正确，新会话完整恢复了各自的摘要。

**第十一批，上传操作的入账边界。** 基线中，同一 CSV 留在上传控件时一次重绘便将 1 笔变为 2 笔。现在解析结果与入账状态按当前选择的 file_id 管理。新 ID 即使内容相同也按主动重传处理；旧账本按原样恢复。单文件失败可重试，其余文件独立入账，写盘失败保留解析结果和旧账本。复审模拟 A、B、C 三个文件，B 先识别失败又遭遇写盘失败，最终账本 3 笔且 A、C 各只识别一次。旧版本活动控件没有保存 file_id，升级时的选择迁移由第十八批处理。

**第十二批，财务画像契约。** 推荐服务原来写 monthly_average 等字段，风险提示却读旧字段导致真实支出变成零。现在优先读当前字段，兼容旧别名并传入当前语言；未知资产名称保留模型原文。月度洞察改为比较最近两个不同的有记录月份，并用最新月合计计算分类占比。测试在旧实现上分别复现了全零画像和错误的 0% 月变化。复审核对了英文提示、最终卡片、跨月缺口和旧别名。

**第十三批，双语消费建议。** 分类节省比例、近期支出阈值与消费集中度各自只有一份判断。多语言文案和插值模板进入 locales，保留取整、分类译名和未知语言的中文回退。对 90 组合成账本逐字比较新旧结果；独立复审另测了阈值等于及略高、未知分类和生成器输入。

**第十四批，分析模型适配。** 储蓄行动与预测说明的两个模型请求统一由 services/insight_narratives 负责。调用方保留计算、公开接口和双语降级，架构测试禁止分析模块直接导入模型 SDK。独立复审逐函数核对提示、超时、响应解析和异常，并运行 20 个分析及集成测试。

**第十五批，对话上下文与重试。** 页面提交当前问题前将历史交给顾问。LangChain 和直接模型请求都读取相同的最近十条消息；页面缓存键增加对话窗口和自然月，既有四参数函数仍可用。已展示部分内容的请求中断后保留原文，不重放、不缓存残缺回答。两个基线测试复现了重复前缀和当前问题重复，独立复审用真实 LangChain 执行器与本地模型替身检查了最终提示。

**第十六批，OCR 文件协议。** 文件批处理和兼容的 extract_text 使用同一交易文本序列化方式。分别验证空文件、空识别、分页顺序、大小上限、用户错误和单文件失败。分页协议使用模拟渲染器，安装 pypdfium2 的环境会额外运行真实双页 PDF 到 PNG 的用例。

**第十七批，推荐问卷与报告。** 问卷当前快照由会话拥有，账本画像、笔数、预算或语言变化才重新生成。同一份简化问卷支持显式重试。服务与控件复用选项解析，拒绝不可选择的答案和重复题目 ID。生成器输入的笔数、退款后净额为零的报告以及未知语言的中文回退均有回归测试。原实现四个用例失败，复审后 38 个推荐与页面用例通过。

**第十八批，上传控件升级。** 主控件使用固定的 bill_import_files 键，旧版尚在浏览器内的文件需要重新选择。独立复审在同一 Streamlit 会话从旧实例升级，新旧控件 ID 不同，原持久账本逐字节一致。

**第十九批，模型传输超时。** Streamlit 工作线程不能用 SIGALRM 中断阻塞请求。自托管的直接模型请求及 LangChain 现在均传入 SDK 支持的超时参数，快速交互 15 秒、常规请求 30 秒，详细报告沿用 90 秒。该值约束单次传输，SDK 重试和多步工具调用仍可延长总耗时。架构测试递归检查模块及子包；复审用四个正反例和真实客户端构造验证。

**第二十批，PDF 资源生命周期。** 空文档和中途渲染出错都关闭已打开的文档。导出图片和缓冲区在每页处理后释放；缺少渲染器时错误文案显示所选文件名。两个原先失败的用例和独立复审覆盖这两条退出路径。


## 当前任务池与决策边界

| 领域 | 现行权威来源和处置 | 继续前所需证据或决定 |
| --- | --- | --- |
| UI 与设计 | utils/design_system 管理 Web 设计变量，utils/ui_components 管理可复用卡片，各页管理表单。Anna 静态包的 CSS 独立随包分发。 | 首页仍登记于 PAGES，侧栏只显示五个业务页面，早期需求仍描述首页。恢复或删除该入口需产品决定。 |
| 领域模型与对外协议 | models/entities 定义 Web 数据，modules/ledger 提供聚合。旧交易可缺少新增字段；推荐 generate 保留四字段，create_plan 保留三元组。OCR 的旧文本接口和 Anna 的标准输入输出协议有独立调用约定。 | Web 累计金额、自然月和 Anna 最近账月的统计周期各异。跨币种汇总、汇率来源，以及“日均”是否按自然日计算，需先统一产品定义。 |
| 状态、缓存与存储 | 五类持久字段以 utils/session 为准；utils/storage 管理同一进程的文件访问。页面拥有问卷快照和当次上传选择。 | Web 当前按文件共享数据。多用户身份、跨进程并发写、断电恢复需确定部署模型和文件所有权。同一字段的并发会话快照仍可能覆盖，文件写入仍可能因进程异常而中断。 |
| 外部服务与异常 | utils/model_config 负责环境配置；模型传输有显式时限。utils/error_handling 处理可展示错误，OCR 文件及 Vision 的错误翻译可懒读当前会话；这是现有无参数构造器的兼容依赖。 | safe_call 的进程信号仅在支持的平台和线程生效。工具级重试策略受宿主协议约束；改统一总时限需先确定各请求的服务目标。 |
| 工具与权限 | Anna 的 app.json 把商店别名映射到工具目录，manifest 使用 bundled 别名，静态页面调用各 executa.json 中的 Hub ID。打包检查按 OCR、问答和推荐逐项核对别名、真实 ID 与页面调用的方法名。Python 标准 logging 按模块记录服务错误。 | 三个工具独立构建和审核。合并协议读写代码或变更宿主权限，需先验证各二进制单独安装与运行；本轮未改受限目录。 |
| 构建与验证 | 项目声明的 Python 依赖在 requirements.txt；environment.yml 引用同一文件。CI 对 modules 与 services 合计设 80% 行覆盖率门槛，先导入两个必需适配器，避免安装问题只表现为跳过。 | 本机 wefinance 的 LangChain、langchain-openai、NumPy 低于声明下限，缺 pypdfium2。锁定新环境、真实模型、Anna 宿主及远端 CI 的验证需可用依赖和运行权限。 |

**验证记录。** 使用隔离的合成账本和禁止外联的 Python 测试，192 项通过，1 项因缺少原生 PDF 包跳过。modules、services、utils 合计行覆盖率为 85%，modules 与 services 合计为 86%，其中每个有代码的模块至少为 82%。两个警告来自本机旧版 LangChain 的弃用提示。Ruff、Node 预算检查及三个 Anna 工具的本地主机协议检查均通过。

Streamlit AppTest 从真实入口走过上传、重绘、洞察、问答和问卷；原生 Chrome 以本地宿主替身载入 Anna 页面，验证 CNY 预算 100、支出 45、余额 55，排除了 USD 交易。真实模型推理、远端 CI、商店安装和线上部署不在这组读数中。
