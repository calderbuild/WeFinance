# WeFinance 架构与治理记录

## 运行边界

2026-11-28 从 c4430a6 核对。自托管 Web 把收据、结构化文件和手工输入转为交易，复用这批交易做洞察、异常反馈、经营分析、问答和投资建议。Anna 商店版由静态页面、宿主存储和三个分别打包的工具组成。两端独立安装。

| 调用端 | 直接依赖与所有权 |
| --- | --- |
| app.py | 注册五个页面，管理导航、语言选择、预算输入、导出与清空确认。原入口还负责恢复数据和刷新异常标记。 |
| pages/bill_upload | 文件分流、导入结果和手工输入。图片和 PDF 交给 OCRService，结构化输入产出同一 Transaction。 |
| pages/spending_insights、business_profile | analysis 提供分类、商户、时间序列和异常报告。洞察页面按交易、白名单、阈值和语言缓存数据。 |
| pages/advisor_chat | session 提供账本、历史、预算及缓存键。ChatManager 顺序尝试本地查询、LangChain 工具和模型响应。 |
| pages/investment_recs | 界面保存问卷，RecommendationService 负责风险、配置比例、财务画像和建议。引导文案原先在页面直接调用模型。 |
| modules/analysis | pandas 和 NumPy 做数值分析；可选模型提供叙述。依赖实体、翻译和错误处理。 |
| services/ocr_service、vision_ocr_service | 前者负责文件上限、PDF 分页、按文件聚合与兼容入口；后者负责模型调用、纠错、校验和交易 ID。 |
| models/entities、utils/transactions | Pydantic 定义交易、明细、洞察、建议和 OCR 结果；交易 ID 纳入来源及行号，允许保留相同金额的多行。 |
| utils/design_system、ui_components、i18n | 设计令牌和布局、业务卡片、双语字典有独立职责。展示用分类翻译保留原始入账分类。 |
| Anna bundle | app.js 处理宿主调用、扫描、概览、问答、推荐和渲染。按最近账月的主币种展示预算。 |
| Anna executas | OCR 使用宿主会话处理图像，问答走采样，推荐使用结构化采样和收入信息。各二进制通过标准输入输出交换消息，归独立审核流程。 |
| 开发与交付 | requirements.txt 定义 Web 运行依赖，environment.yml 引用它并提供 Python 和测试工具。tests.yml 运行 pytest、Ruff 和预算检查。build-executa-binaries.yml 构建独立工具。scripts 提供 OCR 与二进制验收；tools、assets、hackathon、说明文档服务演示和交付。 |

## 状态所有权与兼容契约

| 数据 | 生命周期、读写方与契约 |
| --- | --- |
| transactions、monthly_budget、chat_history、analysis_summary、product_recommendations | Web 的 session 保存活动副本，utils/storage 使用 wefinance_ 前缀写 JSON。刷新恢复，导出读取已保存的值。交易日期按 ISO 文本往返。 |
| anomaly_flags、anomaly_history、trusted_merchants、anomaly_message | Web 会话内由 session 维护。页面反馈按 transaction_id 关联。阈值、白名单和当前语言影响呈现。 |
| locale、i18n、selected_page、表单和上传临时值 | 会话生命周期；页面拥有控件状态，i18n 管理词典，语言切换触发重绘。 |
| chat_cache、版本号；仪表板和推荐结果缓存 | 账本或预算写入使聊天缓存失效；页面缓存属于 Streamlit。修改缓存键需要对照其每个业务输入。 |
| Anna transactions、budgets、旧 budget | 宿主存储；Overview、Ask、Recommend 读取页面活动副本。旧单值预算归首次打开概览的币种，已有分币种预算优先。 |
| 模型、身份与权限 | 自托管服务从进程环境读取 API 配置，Vision 和文本有不同缺省模型。Anna 通过 manifest 声明宿主工具和存储权限，各工具在宿主授权下执行。 |

## 历史决策与治理任务池

| 项目 | 方案取舍、兼容要求或验收 |
| --- | --- |
| 账单导入 | 将格式探测、列映射、ID、错误翻译收进独立模块，页面保留控件。以伪装成 CSV 的工作簿、缺列、空行、旧 ID 和双语错误验收。 |
| 账本分析 | 抽取顾问共用的交易归一和月度支出；推荐的空分类有单独含义。保留公开分析入口。 |
| Anna 预算 | 直接导入与浏览器共用的预算规则，删除测试中剥离 SDK 和复制源码的逻辑。 |
| 会话恢复与导出 | 入口和 session 重复声明持久字段及默认值。保留五个键、旧交易、导出形状及恢复时机。 |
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
