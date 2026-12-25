"""Exchange rates for playing in other currencies. Run on its own, or automatically with each gathering run."""
import json

import requests

import store

RATES_PATH = store.DATA / "rates.json"
CURRENCIES = ("CAD", "EUR", "GBP", "AUD", "NZD", "JPY", "INR", "CHF", "SEK", "NOK", "DKK", "PLN", "MXN", "BRL", "SGD", "HKD", "KRW", "ZAR")


def refresh() -> str:
    """Download today's rates (US dollar to each currency). On any problem the existing file is left alone."""
    try:
        r = requests.get("https://api.frankfurter.dev/v1/latest", params={"base": "USD", "symbols": ",".join(CURRENCIES)}, timeout=20)
        r.raise_for_status()
        data = r.json()
        rates = {c: float(data["rates"][c]) for c in CURRENCIES}
        if any(v <= 0 for v in rates.values()):
            raise ValueError("a rate is zero or negative")
        text = json.dumps({"base": "USD", "date": data["date"], "rates": rates}, indent=2) + "\n"
    except (requests.RequestException, ValueError, KeyError, TypeError) as e:
        return f"rates    not updated, keeping the old ones ({type(e).__name__}: {str(e)[:120]})"
    store._write_atomic(RATES_PATH, text.encode("utf-8"))
    return f"rates    updated to {data['date']}"


if __name__ == "__main__":
    print(refresh())
