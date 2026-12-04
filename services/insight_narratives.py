"""把已计算的账本指标转为模型建议和预测说明。"""

from __future__ import annotations

import json
import logging
from typing import Dict, List

from openai import OpenAI

from utils.error_handling import safe_call
from utils.model_config import STANDARD_REQUEST_SECONDS, ModelConfig

logger = logging.getLogger(__name__)


@safe_call(timeout=STANDARD_REQUEST_SECONDS, fallback=None, error_message="LLM建议生成失败")
def generate_saving_actions(
    category: str,
    delta_amount: float,
    delta_pct: float,
    context: Dict[str, float],
    locale: str = "zh_CN",
) -> List[str] | None:
    """
    使用LLM生成个性化消费建议

    Args:
        category: 消费类别
        delta_amount: 增加的金额
        delta_pct: 增加的百分比
        context: 用户财务上下文（monthly_total, category_ratio等）
        locale: 语言区域

    Returns:
        建议列表，失败返回None（触发fallback）
    """
    config = ModelConfig.from_env()
    if not config.api_key:
        logger.warning("OPENAI_API_KEY未配置，跳过LLM建议生成")
        return None

    client = OpenAI(api_key=config.api_key, base_url=config.base_url)

    # 根据语言选择提示词
    if locale == "en_US":
        prompt = f"""You are a professional financial advisor. The user's spending in "{category}" category increased by {delta_pct:.1f}% (extra ${delta_amount:.0f}) compared to last month.

User financial background:
- Monthly total spending: ${context.get("monthly_total", 0):.2f}
- This category ratio: {context.get("category_ratio", 0):.1f}%

Generate 2-3 actionable saving tips:
1. Specific and feasible (not generic "reduce XX")
2. Quantify potential savings (estimate based on ${delta_amount}, max 80%)
3. Consider user's quality of life

Return JSON format:
[
  {{"action": "specific tip", "potential_save": estimated_amount}},
  {{"action": "...", "potential_save": ...}}
]

Requirements:
- Tips must be actionable
- Savings must be realistic
- Focus on quality over quantity
"""
    else:
        prompt = f"""你是专业的理财顾问。用户在「{category}」类别的支出比上月增加了{delta_pct:.1f}%（多花¥{delta_amount:.0f}）。

用户财务背景：
- 月总支出: ¥{context.get("monthly_total", 0):.2f}
- 该类别占比: {context.get("category_ratio", 0):.1f}%

请生成2-3条可操作的节约建议：
1. 具体可行（不要"减少XX"这种废话）
2. 量化节约金额（基于¥{delta_amount}推算合理比例，不超过80%）
3. 考虑用户实际生活质量（不要过度节省）

返回JSON格式：
[
  {{"action": "具体建议文本", "potential_save": 预计节省金额}},
  {{"action": "...", "potential_save": ...}}
]

要求：
- 建议必须具体可执行
- 节省金额要符合实际
- 关注生活质量，不建议过度节省
"""

    try:
        response = client.chat.completions.create(
            timeout=STANDARD_REQUEST_SECONDS,
            model=config.model,
            temperature=0.3,  # 允许一定创造性
            messages=[
                {
                    "role": "system",
                    "content": (
                        "You are a financial advisor expert at giving practical advice based on real data."
                        if locale == "en_US"
                        else "你是理财建议专家，擅长根据真实数据给出可行建议。"
                    ),
                },
                {"role": "user", "content": prompt},
            ],
        )

        content = response.choices[0].message.content
        if not content:
            return None

        # 清理markdown代码块
        content = content.strip()
        if content.startswith("```json"):
            content = content[7:]
        elif content.startswith("```"):
            content = content[3:]
        if content.endswith("```"):
            content = content[:-3]
        content = content.strip()

        data = json.loads(content)
        if not isinstance(data, list) or len(data) == 0:
            logger.warning(f"LLM返回格式错误: {data}")
            return None

        # 构建建议文本
        actions = []
        for item in data:
            action_text = item.get("action", "")
            save_amount = float(item.get("potential_save", 0))
            if action_text and save_amount > 0:
                if locale == "en_US":
                    actions.append(
                        f"{action_text}, potential save ${save_amount:.0f}/month"
                    )
                else:
                    actions.append(f"{action_text}，预计月省¥{save_amount:.0f}")

        if actions:
            logger.info(f"LLM成功生成{len(actions)}条建议（{category}类别）")
            return actions

        return None

    except json.JSONDecodeError as e:
        logger.warning(f"LLM响应JSON解析失败: {e}")
        return None
    except Exception as e:
        logger.warning(f"LLM建议生成异常: {e}")
        return None


@safe_call(timeout=STANDARD_REQUEST_SECONDS, fallback=None, error_message="预测解释生成失败")
def explain_forecast(
    decision_log: Dict[str, object],
    locale: str = "zh_CN",
) -> str | None:
    """
    Convert the rule-engine forecast decision log into a natural-language
    explanation, mirroring the hybrid rule-engine + LLM pattern used by
    generate_saving_actions above: the rule engine computes the
    numbers, the LLM only explains them (it is not allowed to invent numbers).
    """
    config = ModelConfig.from_env()
    if not config.api_key:
        logger.warning("OPENAI_API_KEY未配置，跳过预测解释生成")
        return None

    client = OpenAI(api_key=config.api_key, base_url=config.base_url)

    risk_flag = str(decision_log.get("risk_flag", "flat"))
    slope_ratio_pct = float(decision_log.get("slope_ratio", 0.0) or 0.0) * 100
    r_squared = float(decision_log.get("r_squared", 0.0) or 0.0)
    volatility = float(decision_log.get("volatility", 0.0) or 0.0)
    periods_ahead = int(decision_log.get("periods_ahead", 3) or 3)
    first_forecast = float(decision_log.get("first_forecast", 0.0) or 0.0)
    last_actual = float(decision_log.get("last_actual", 0.0) or 0.0)
    history_points = int(decision_log.get("history_points", 0) or 0)

    if locale == "en_US":
        prompt = f"""You are a financial analyst explaining a spending forecast to a small-business owner or freelancer with no finance background.

Forecast facts (already computed by a rule engine -- do not invent new numbers, only explain these):
- Method: linear trend extrapolation over {history_points} historical periods
- Trend direction: {risk_flag} ({slope_ratio_pct:.1f}% change per period relative to average spending)
- Fit quality (R-squared): {r_squared:.2f} (closer to 1.0 = more reliable trend)
- Historical volatility (residual std dev): {volatility:.0f}
- Last actual period spending: {last_actual:.0f}
- Next period forecast: {first_forecast:.0f}
- Forecasting {periods_ahead} period(s) ahead

Write a 2-3 sentence explanation using a "Because... therefore..." causal structure, plain language, no jargon. If R-squared is below 0.3, explicitly say the trend is not very reliable. End with one concrete, actionable suggestion. Frame the forecast as a projection based on historical trend only, never as a guaranteed outcome."""
    else:
        prompt = f"""你是一名财务分析师，正在向没有专业财务背景的个体户/自由职业者解释一份支出预测。

预测事实（已由规则引擎计算好，不要编造新数字，只负责解释）：
- 方法：基于最近 {history_points} 期历史数据的线性趋势外推
- 趋势方向：{risk_flag}（相对历史均值每期变化 {slope_ratio_pct:.1f}%）
- 拟合优度（R²）：{r_squared:.2f}（越接近1趋势越可信）
- 历史波动（残差标准差）：{volatility:.0f}
- 最近一期实际支出：{last_actual:.0f}
- 下一期预测支出：{first_forecast:.0f}
- 本次预测未来 {periods_ahead} 期

用"因为…所以…"的因果句式写2-3句解释，语言通俗、不要术语堆砌。如果R²低于0.3，要明确指出这个趋势不太可靠。结尾给一条具体可执行的建议。把预测表述为基于历史趋势的推算，不要说成一定会发生的结果。"""

    try:
        response = client.chat.completions.create(
            timeout=STANDARD_REQUEST_SECONDS,
            model=config.model,
            temperature=0.3,
            messages=[
                {
                    "role": "system",
                    "content": (
                        "You are a financial analyst who explains forecasts transparently and never overstates certainty."
                        if locale == "en_US"
                        else "你是财务分析师，解释预测时保持透明，不夸大确定性。"
                    ),
                },
                {"role": "user", "content": prompt},
            ],
        )
        content = response.choices[0].message.content
        if not content:
            return None
        return content.strip()
    except Exception as e:  # noqa: BLE001 - mirrors existing LLM helper's catch-all
        logger.warning(f"预测解释生成异常: {e}")
        return None
