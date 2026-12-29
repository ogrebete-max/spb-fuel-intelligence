"""What the sources said and we read wrong, found on 28 Dec 2026.

With the shortage over, a review of the live data found stations called «нет»
or «появилось только что» for reasons that were ours, not the pumps'.
"""

from __future__ import annotations

from datetime import datetime, timezone
import unittest

from scripts.build_snapshot import prediction_row
from src.evidence_engine import travel_advice
from src.history import timeline_for, update_history_data
from src.sources_live import normalize_toplivo_direct
from tests.test_history import snapshot


def said(brand, *fuels):
    """grade → every availability the relay's rows are read as."""
    record = normalize_toplivo_direct({"b": brand, "n": "1", "a": "дом 1", "la": 60.0, "lo": 30.3, "f": [list(fuel) for fuel in fuels]}, updated_at=None)[0]
    out = {}
    for row in record["evidence"]:
        out.setdefault(row["grade"], []).append(row["availability"])
    return out


class RelayRowsTests(unittest.TestCase):
    def test_teboils_blank_rows_do_not_deny_what_it_sells(self):
        # A Teboil of that day: its products with prices, then blank rows.
        got = said("TEBOIL", ("АИ-92-К5", 69.7, 1), ("АИ-95-К5", 74.6, 1), ("ДТ-З-К5", 84.8, 1),
                   ("92", "", 0), ("95", "", 0), ("ДТ", "", 0), ("ДТ зимн*", "", 0))
        self.assertEqual(got.get("AI92"), ["AVAILABLE"])
        self.assertEqual(got.get("AI95"), ["AVAILABLE"])
        self.assertEqual(got.get("DT"), ["AVAILABLE"])

    def test_teboils_zero_without_a_price_says_nothing(self):
        self.assertNotIn("AI95", said("TEBOIL", ("АИ-92-К5", 69.7, 1), ("95", "", 0), ("АИ-95-К5", "", 0)))

    def test_winter_diesel_on_sale_outweighs_absent_summer_diesel(self):
        self.assertEqual(said("GPN", ("ДТл", 80.0, 0), ("ДТз", 85.0, 1)).get("DT"), ["AVAILABLE"])

    def test_another_networks_no_is_still_a_no(self):
        self.assertEqual(said("GPN", ("АИ-95", 74.0, 0)).get("AI95"), ["NOT_AVAILABLE"])
        self.assertEqual(said("TATNEFT", ("АИ-95", "", 0)).get("AI95"), ["NOT_AVAILABLE"])


    def test_lukoils_euro_is_its_plain_fuel(self):
        # Кушелевская дорога that day: 95 plain and branded, plain diesel.
        got = said("LUKOIL", ("АИ 92 ЭКТО", "", 1), ("АИ 95 ЕВРО", "", 1), ("АИ 95 ЭКТО", "", 1),
                   ("ДИЗЕЛЬ ЕВРО", "", 1), ("АИ 100 ЭКТО", "", 0), ("ДИЗЕЛЬ ЭКТО", "", 0))
        self.assertEqual(got.get("AI95"), ["AVAILABLE"])
        self.assertEqual(got.get("DT"), ["AVAILABLE"])
        # The branded fuel still does not answer for the plain one, and a zero
        # without a price denies nothing.
        self.assertNotIn("AI92", got)
        self.assertNotIn("AI95", said("LUKOIL", ("АИ 95 ЕВРО", "", 0), ("АИ 95 ЭКТО", "", 1)))
        # Another network's «Евро» stays a blend of its own.
        self.assertNotIn("AI95", said("GPN", ("АИ-95 ЕВРО", 80.0, 1)))


class ForecastTests(unittest.TestCase):
    def test_a_forecast_does_not_make_an_old_cap_todays(self):
        row = prediction_row({"b": "Роснефть", "a": "дом 1", "la": 60.0, "lo": 30.3, "f": {
            "95": {"t": "H", "src": {"a": 1798573424, "t": 1798573909}, "lim": 30}}})
        self.assertEqual([(item["grade"], item["availability"], item["limit_liters"]) for item in row["evidence"]], [("AI95", "LIKELY", None)])


class JustAppearedTests(unittest.TestCase):
    STATE = {"status": "CAN_REFUEL", "trust_score": 80, "probability": 0.95, "confirmations": 5}

    def test_only_fuel_that_was_gone_appears(self):
        after_no = travel_advice(self.STATE, {"duration_seconds": 300, "last_transition": {"kind": "BECAME_AVAILABLE"}})
        self.assertIn("появилось только что", after_no["caution"])
        self.assertIn("держится 5 мин", after_no["summary"])
        after_gap = travel_advice(self.STATE, {"duration_seconds": 300, "last_transition": {"kind": "NEW_POSITIVE_SIGNAL"}})
        self.assertIsNone(after_gap["caution"])
        self.assertNotIn("держится", after_gap["summary"])

    def test_a_long_run_is_told_whatever_it_began_with(self):
        advice = travel_advice(self.STATE, {"duration_seconds": 5 * 3600, "last_transition": {"kind": "NEW_POSITIVE_SIGNAL"}})
        self.assertIn("держится 5 ч", advice["summary"])

    def test_from_limited_to_available_nothing_appeared(self):
        history = update_history_data(None, snapshot("2026-12-28T10:00:00Z", "LIMITED")[0])
        history = update_history_data(history, snapshot("2026-12-28T10:10:00Z", "AVAILABLE")[0])
        last, station = snapshot("2026-12-28T10:20:00Z", "AVAILABLE")
        history = update_history_data(history, last)
        entry = next(iter(history["entries"].values()))
        self.assertEqual(entry["transitions"][-1]["kind"], "STATUS_CHANGED")
        view = timeline_for(history, station, "AI95", now=datetime(2026, 12, 28, 10, 21, tzinfo=timezone.utc), current_status="CAN_REFUEL")
        self.assertFalse(view["appeared_recent"])
        self.assertGreaterEqual(view["duration_seconds"], 20 * 60)

    def test_the_count_does_not_reach_back_over_a_no(self):
        history = None
        for minute, answer in ((0, "AVAILABLE"), (10, "NOT_AVAILABLE"), (20, "LIMITED"), (30, "AVAILABLE")):
            last, _ = snapshot(f"2026-12-28T10:{minute:02d}:00Z", answer)
            history = update_history_data(history, last)
        entry = next(iter(history["entries"].values()))
        self.assertEqual(entry["positive_since"], "2026-12-28T10:20:00Z")
        self.assertIsNone(entry["negative_since"])


if __name__ == "__main__":
    unittest.main()
