"""LangChain-based conversational agent with finance-specific tools."""

from __future__ import annotations

from typing import Iterable

from dotenv import load_dotenv
from langchain.agents import AgentExecutor, AgentType, Tool, initialize_agent
from langchain.memory import ConversationBufferMemory
from langchain_openai import ChatOpenAI

from models.entities import Transaction
from modules.ledger import (
    calculate_category_totals,
    current_month_spent,
    normalize_transactions,
)
from utils.i18n import I18n
from utils.model_config import STANDARD_REQUEST_SECONDS, TEXT_MODEL, ModelConfig

load_dotenv()


class LangChainFinanceAgent:
    """Wraps LangChain AgentExecutor with finance-aware tools."""

    def __init__(
        self,
        transactions: Iterable[Transaction | dict],
        *,
        monthly_budget: float = 0.0,
        model: str = TEXT_MODEL,
        api_key: str | None = None,
        base_url: str | None = None,
        locale: str = "en_US",
        history: Iterable[dict] = (),
    ) -> None:
        self.transactions = normalize_transactions(transactions)
        self.monthly_budget = monthly_budget
        self.model = model
        config = ModelConfig.from_env()
        self.api_key = api_key or config.api_key
        self.base_url = base_url or config.base_url
        self.currency_symbol = I18n(locale).currency_symbol

        if not self.api_key:
            raise RuntimeError(
                "OPENAI_API_KEY is not configured; LangChain agent unavailable."
            )

        self._setup_agent(history)

    def _tool_query_budget(self, _: str) -> str:
        spent = current_month_spent(self.transactions)
        if self.monthly_budget <= 0:
            return "You haven't set a monthly budget yet. Please set one first."
        remaining = max(0.0, self.monthly_budget - spent)
        return (
            f"Monthly budget: {self.currency_symbol}{self.monthly_budget:.2f}; "
            f"spent: {self.currency_symbol}{spent:.2f}; "
            f"remaining: {self.currency_symbol}{remaining:.2f}."
        )

    def _tool_query_spending(self, _: str) -> str:
        totals = calculate_category_totals(self.transactions)
        if not totals:
            return "No spending data recorded yet."
        lines = [
            f"{category}: {self.currency_symbol}{amount:.2f}"
            for category, amount in sorted(
                totals.items(), key=lambda item: item[1], reverse=True
            )
        ]
        return "Top category spending (up to 5):\n" + "\n".join(lines[:5])

    def _tool_query_category(self, category: str) -> str:
        category = category.strip()
        if not category:
            return "Please provide a category to query."
        totals = calculate_category_totals(self.transactions)
        amount = totals.get(category)
        if amount is None:
            return f"No spending records found for category '{category}'."
        return f"Estimated spending for '{category}' is {self.currency_symbol}{amount:.2f}."

    def _setup_agent(self, history: Iterable[dict]) -> None:
        llm = ChatOpenAI(
            timeout=STANDARD_REQUEST_SECONDS,
            model=self.model,
            temperature=0.3,
            api_key=self.api_key,
            base_url=self.base_url,
        )
        memory = ConversationBufferMemory(
            memory_key="chat_history", return_messages=True
        )
        for message in history:
            if message.get("role") == "user":
                memory.chat_memory.add_user_message(message["content"])
            elif message.get("role") == "assistant":
                memory.chat_memory.add_ai_message(message["content"])
        tools = [
            Tool(
                name="query_budget",
                func=self._tool_query_budget,
                description="Query remaining budget for the current month.",
            ),
            Tool(
                name="query_spending",
                func=self._tool_query_spending,
                description="Summarise spending totals across categories.",
            ),
            Tool(
                name="query_category",
                func=self._tool_query_category,
                description="Return spending for a specific category name.",
            ),
        ]

        self.agent: AgentExecutor = initialize_agent(
            tools=tools,
            llm=llm,
            agent=AgentType.CONVERSATIONAL_REACT_DESCRIPTION,
            memory=memory,
            verbose=False,
        )

    def run(self, query: str) -> str:
        """Execute query through LangChain agent."""
        try:
            return self.agent.run(query)
        except Exception as exc:  # pylint: disable=broad-except
            raise RuntimeError(
                "LangChain agent failed to run. Please try again later."
            ) from exc
