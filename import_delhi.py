"""Import the full-year columns from the Delhi Police 'Crime in Delhi' release."""
import hashlib
import io
import re

import httpx
from pypdf import PdfReader

from police import DATA, save

URL = "https://delhipolice.gov.in/Images/HTMLfiles/Crime%20In%20Delhi(2).pdf"
DIGEST = "f76dfb8634c329c6d06cbe70c45656873b080683b2fc4f524412558989347c17"


def extract(pdf):
    if hashlib.sha256(pdf).hexdigest() != DIGEST:
        raise ValueError("Delhi Police PDF changed. Review its headings before reimporting.")
    text = PdfReader(io.BytesIO(pdf)).pages[0].extract_text()
    text = re.sub(r"TOTAL NON\s+HEINOUS\s+", "TOTAL NON HEINOUS ", text)
    years = list(range(2011, 2022))
    series = {}
    for line in text.splitlines():
        match = re.fullmatch(r"([A-Z. /]+?)\s+(\d+(?:\s+\d+){12})", line.strip())
        if match:
            # Last two columns are Jan–15 July comparisons, not annual observations.
            series[match[1]] = list(map(int, match[2].split()))[:len(years)]
    if len(series) != 21 or any(
        series["TOTAL IPC"][i] != series["TOTAL HEINOUS"][i] + series["TOTAL NON HEINOUS"][i]
        for i in range(len(years))
    ):
        raise ValueError("Incomplete Delhi table")
    return {"source": URL, "sha256": DIGEST, "years": years, "series": series}


if __name__ == "__main__":
    response = httpx.get(URL, timeout=30, follow_redirects=True)
    response.raise_for_status()
    save(DATA / "delhi.json", extract(response.content))
