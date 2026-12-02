#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
demo_analyzer.py — разбор демки CS2 для вкладки «ИИ-Разбор».

Что считает:
  • ранние смерти (первые 20 секунд раунда) с разбивкой CT / T;
  • гранаты: куплено / брошено / осталось при смерти (если демка отдаёт инвентарь);
  • урон от гранат;
  • точность первого выстрела (эвристика: weapon_fire → player_hurt);
  • экономику: доля эко / форс-баев;
  • K/D/A, ADR, HS%, раунды.

Результат — JSON, который страница принимает в блок «Перетащи сюда report.json».

Установка:
    pip install demoparser2 pandas

Запуск:
    python demo_analyzer.py match.dem --player Demorix777
    python demo_analyzer.py match.dem --player Demorix777 --llm auto
    python demo_analyzer.py --sample sample-report.json     # демо-отчёт без демки

LLM (необязательно) — переменные окружения:
    OPENAI_API_KEY   (+ OPENAI_BASE_URL, OPENAI_MODEL)
    GEMINI_API_KEY   (OpenAI-совместимый эндпоинт Google)
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request
from bisect import bisect_left
from pathlib import Path

TICKRATE = 64                 # CS2 = 64 тика/сек
EARLY_WINDOW_SEC = 20.0       # «ранняя смерть» — первые 20 секунд раунда
SHOT_WINDOW_TICKS = int(TICKRATE * 0.35)  # окно попадания для первого выстрела

GRENADES = {
    "weapon_smokegrenade": "smoke", "smokegrenade": "smoke",
    "weapon_flashbang": "flash", "flashbang": "flash",
    "weapon_hegrenade": "he", "hegrenade": "he",
    "weapon_molotov": "molotov", "molotov": "molotov",
    "weapon_incgrenade": "incendiary", "incgrenade": "incendiary",
    "weapon_decoy": "decoy", "decoy": "decoy",
}
GRENADE_DAMAGE_WEAPONS = {"hegrenade", "molotov", "inferno", "incgrenade", "decoy", "weapon_hegrenade"}


# --------------------------------------------------------------------------
# Утилиты
# --------------------------------------------------------------------------

def fail(message: str, code: int = 1) -> None:
    print("\n[!] " + message + "\n", file=sys.stderr)
    raise SystemExit(code)


def records(df) -> list[dict]:
    """DataFrame из demoparser2 → список словарей (терпимо к None)."""
    if df is None:
        return []
    if hasattr(df, "to_dict"):
        try:
            return df.to_dict("records")
        except Exception:
            return []
    if isinstance(df, list):
        return df
    return []


def get(row: dict, *names, default=None):
    """Достаёт значение по нескольким возможным именам колонок."""
    for name in names:
        if name in row and row[name] is not None:
            return row[name]
    return default


def as_float(value, default=0.0) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def as_int(value, default=0) -> int:
    try:
        return int(float(value))
    except (TypeError, ValueError):
        return default


def pct(part, total) -> float:
    return round(100.0 * part / total, 1) if total else 0.0


# --------------------------------------------------------------------------
# Парсинг демки
# --------------------------------------------------------------------------

class DemoAnalysis:
    def __init__(self, demo_path: str, player: str):
        try:
            from demoparser2 import DemoParser
        except ImportError:
            fail(
                "Не установлен demoparser2.\n"
                "    pip install demoparser2 pandas\n"
                "Либо сгенерируй демо-отчёт без демки: python demo_analyzer.py --sample"
            )

        self.path = demo_path
        self.player = player
        self.parser = DemoParser(demo_path)
        self.warnings: list[str] = []

        self.header = {}
        try:
            self.header = self.parser.parse_header() or {}
        except Exception as exc:  # заголовок не критичен
            self.warnings.append(f"parse_header: {exc}")

        self.round_starts, self.round_event = self._round_starts()
        self.deaths = self._events("player_death", player=["team_num"])
        self.hurts = self._events("player_hurt")
        self.fires = self._events("weapon_fire")
        self.purchases = self._events("item_purchase")
        self.grenade_thrown = self._events("grenade_thrown")

    # -------------------------- базовые события --------------------------

    def _events(self, name: str, player=None, other=None) -> list[dict]:
        try:
            df = self.parser.parse_event(name, player=player or [], other=other or [])
            return records(df)
        except Exception as exc:
            self.warnings.append(f"event {name}: {exc}")
            return []

    def _round_starts(self) -> tuple[list[int], str]:
        """Тики начала раундов. round_freeze_end — самый надёжный в CS2."""
        for event in ("round_freeze_end", "round_start", "round_announce_match_start"):
            rows = self._events(event)
            ticks = sorted(as_int(get(r, "tick")) for r in rows if get(r, "tick") is not None)
            if ticks:
                return ticks, event
        self.warnings.append("не нашёл событий начала раунда — ранние смерти не посчитаются")
        return [], "none"

    # --------------------------- игрок -----------------------------------

    def _own_deaths(self) -> list[dict]:
        return [d for d in self.deaths if str(get(d, "user_name", default="")) == self.player]

    def _own_hurts(self) -> list[dict]:
        return [h for h in self.hurts if str(get(h, "attacker_name", default="")) == self.player]

    def available_players(self) -> list[str]:
        names = set()
        for d in self.deaths:
            for key in ("user_name", "attacker_name"):
                value = get(d, key)
                if value:
                    names.add(str(value))
        return sorted(names)

    # ------------------------ ранние смерти -------------------------------

    def early_deaths(self) -> dict:
        starts = self.round_starts
        result = {
            "window_sec": EARLY_WINDOW_SEC,
            "ct_pct": None, "t_pct": None,
            "ct": {"count": 0, "deaths": 0, "pct": 0.0},
            "t": {"count": 0, "deaths": 0, "pct": 0.0},
            "first_blood_deaths": 0,
        }
        if not starts:
            return result

        own = self._own_deaths()
        if not own:
            result["note"] = "смертей игрока не найдено"
            return result

        sides = {"2": "t", "3": "ct", "CT": "ct", "TERRORIST": "t", "T": "t", 2: "t", 3: "ct"}
        for death in own:
            tick = as_int(get(death, "tick"))
            idx = bisect_left(starts, tick) - 1
            if idx < 0:
                continue
            seconds = (tick - starts[idx]) / TICKRATE
            if seconds > EARLY_WINDOW_SEC:
                continue

            team = get(death, "team_num", "team", default=None)
            side = sides.get(team) or sides.get(str(team))
            bucket = "ct" if side == "ct" else "t" if side == "t" else None
            if bucket:
                result[bucket]["count"] += 1

        # всего смертей по сторонам
        for death in own:
            team = get(death, "team_num", "team", default=None)
            side = sides.get(team) or sides.get(str(team))
            if side in ("ct", "t"):
                result[side]["deaths"] += 1

        for side in ("ct", "t"):
            result[side]["pct"] = pct(result[side]["count"], result[side]["deaths"])
            result[f"{side}_pct"] = result[side]["pct"]

        return result

    def first_blood_deaths(self) -> int:
        """Смерти игрока, открывавшие раунд (первая смерть раунда)."""
        if not self.round_starts:
            return 0
        counts = 0
        by_round: dict[int, list[dict]] = {}
        for death in self.deaths:
            tick = as_int(get(death, "tick"))
            idx = bisect_left(self.round_starts, tick) - 1
            if idx >= 0:
                by_round.setdefault(idx, []).append(death)
        for _, deaths in by_round.items():
            deaths.sort(key=lambda d: as_int(get(d, "tick")))
            if deaths and str(get(deaths[0], "user_name", default="")) == self.player:
                counts += 1
        return counts

    # --------------------------- гранаты ---------------------------------

    def utility(self) -> dict:
        bought = 0
        for row in self.purchases:
            if str(get(row, "user_name", "user", default="")) != self.player:
                continue
            weapon = str(get(row, "weapon", "weapon_name", "item", default="")).lower()
            if weapon in GRENADES or any(g in weapon for g in ("smoke", "flash", "hegrenade", "molotov", "incendiary", "decoy")):
                bought += 1

        used = 0
        for row in self.grenade_thrown:
            if str(get(row, "user_name", "user", default="")) != self.player:
                continue
            used += 1

        # Урон от гранат
        damage = 0
        for row in self._own_hurts():
            weapon = str(get(row, "weapon", "weapon_name", default="")).lower()
            if weapon in GRENADE_DAMAGE_WEAPONS or "grenade" in weapon or "molotov" in weapon or "inferno" in weapon:
                damage += as_int(get(row, "dmg_health", "dmg_health_real", default=0))

        # Попытка достать инвентарь на момент смерти (если версия demoparser2 умеет)
        unused = None
        method = "purchased_minus_thrown"
        own = self._own_deaths()
        if own:
            ticks = [as_int(get(d, "tick")) for d in own if get(d, "tick") is not None]
            inv_rows: list[dict] = []
            for prop in ("inventory", "equipment", "weapons"):
                try:
                    inv_rows = records(self.parser.parse_ticks([prop], ticks=ticks))
                    if inv_rows:
                        break
                except Exception:
                    continue
            if inv_rows:
                total_unused = 0
                for row in inv_rows:
                    if str(get(row, "name", "user_name", default="")) != self.player:
                        continue
                    blob = str(get(row, "inventory", "equipment", "weapons", default="")).lower()
                    total_unused += sum(1 for token in blob.replace("|", ",").split(",") if token.strip() in GRENADES)
                if total_unused:
                    unused = total_unused
                    method = "inventory_at_death"

        if unused is None:
            unused = max(0, bought - used)

        return {
            "bought": bought,
            "used": used,
            "unused_at_death": unused,
            "damage": damage,
            "method": method,
        }

    # ----------------------- первый выстрел -------------------------------

    def first_shot(self) -> dict:
        """Эвристика: выстрел попал, если в течение ~0.35 c был player_hurt
        от того же игрока тем же оружием. Это не «идеальная» точность,
        но хорошо отражает привычку стрелять без остановки."""
        shots = [r for r in self.fires if str(get(r, "user_name", "user", default="")) == self.player]
        if not shots:
            return {"shots": 0, "hits": 0, "accuracy_pct": None, "hs_pct": None, "method": "unavailable"}

        hurts = sorted(
            (
                (as_int(get(h, "tick")), str(get(h, "attacker_name", default="")),
                 str(get(h, "weapon", "weapon_name", default="")).lower(),
                 str(get(h, "hitgroup", default="")).lower())
                for h in self.hurts
            ),
            key=lambda x: x[0],
        )
        hurt_ticks = [h[0] for h in hurts]

        hits = 0
        head_hits = 0
        for shot in shots:
            tick = as_int(get(shot, "tick"))
            weapon = str(get(shot, "weapon", "weapon_name", default="")).lower()
            lo = bisect_left(hurt_ticks, tick)
            for i in range(lo, min(lo + 6, len(hurts))):
                h_tick, attacker, h_weapon, hitgroup = hurts[i]
                if h_tick - tick > SHOT_WINDOW_TICKS:
                    break
                if attacker != self.player:
                    continue
                if h_weapon and weapon and h_weapon != weapon:
                    continue
                hits += 1
                if hitgroup == "head":
                    head_hits += 1
                break

        return {
            "shots": len(shots),
            "hits": hits,
            "accuracy_pct": pct(hits, len(shots)),
            "hs_pct": pct(head_hits, hits),
            "method": "weapon_fire->player_hurt (0.35s window)",
        }

    # --------------------------- экономика -------------------------------

    def economy(self) -> dict:
        if not self.round_starts:
            return {}
        try:
            rows = records(self.parser.parse_ticks(["current_equip_value"], ticks=self.round_starts))
        except Exception as exc:
            self.warnings.append(f"economy: {exc}")
            return {}

        values = []
        for row in rows:
            if str(get(row, "name", "user_name", default="")) != self.player:
                continue
            values.append(as_int(get(row, "current_equip_value", "equip_value", default=0)))

        if not values:
            return {}

        eco = sum(1 for v in values if v < 1500)
        force = sum(1 for v in values if 1500 <= v < 3500)
        full = sum(1 for v in values if v >= 3500)

        return {
            "rounds": len(values),
            "avg_equip_value": round(sum(values) / len(values)),
            "eco_pct": pct(eco, len(values)),
            "force_buy_pct": pct(force, len(values)),
            "full_buy_pct": pct(full, len(values)),
        }

    # ----------------------------- итог ----------------------------------

    def summary(self) -> dict:
        own_deaths = self._own_deaths()
        kills = sum(1 for d in self.deaths if str(get(d, "attacker_name", default="")) == self.player)
        assists = sum(1 for d in self.deaths if str(get(d, "assister_name", "assister", default="")) == self.player)

        damage = sum(
            as_int(get(h, "dmg_health", "dmg_health_real", default=0))
            for h in self._own_hurts()
            if str(get(h, "attacker_name", default="")) == self.player
            and str(get(h, "user_name", default="")) != self.player  # без self-damage
        )

        rounds = len(self.round_starts)
        if not rounds:
            rounds = max((as_int(get(d, "total_rounds_played", default=0)) for d in self.deaths), default=0) + 1

        hs_kills = sum(
            1 for d in self.deaths
            if str(get(d, "attacker_name", default="")) == self.player and as_int(get(d, "headshot", default=0)) == 1
        )

        deaths = len(own_deaths)
        return {
            "rounds": rounds,
            "kills": kills,
            "deaths": deaths,
            "assists": assists,
            "kd": round(kills / deaths, 2) if deaths else 0.0,
            "adr": round(damage / rounds, 1) if rounds else 0.0,
            "hs_pct": pct(hs_kills, kills),
            "total_damage": damage,
        }

    def run(self) -> dict:
        own = self._own_deaths()
        if self.deaths and not own:
            names = ", ".join(self.available_players()[:20])
            fail(
                f"В демке нет игрока «{self.player}».\n"
                f"    Доступные ники: {names}\n"
                f"    Запусти с флагом: --player \"точный_ник\""
            )

        summary = self.summary()
        early = self.early_deaths()
        early["first_blood_deaths"] = self.first_blood_deaths()

        report = {
            "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "player": self.player,
            "demo": str(Path(self.path).name),
            "match": {
                "map": str(self.header.get("map_name") or self.header.get("map") or "unknown"),
                "score": None,
                "date": str(self.header.get("demo_file_stamp") or ""),
            },
            "summary": summary,
            "early_deaths": early,
            "utility": self.utility(),
            "first_shot": self.first_shot(),
            "economy": self.economy(),
            "warnings": self.warnings,
        }
        return report


# --------------------------------------------------------------------------
# LLM-обогащение (опционально)
# --------------------------------------------------------------------------

PROMPT = """Ты — тренер по CS2 уровня FACEIT 10. Ниже JSON с цифрами разбора демки одного игрока.
Верни СТРОГО JSON без markdown и без текста вокруг:
{{
  "summary": "1-2 предложения: главная проблема и что она стоит по раундам",
  "score": 0-100,
  "issues": [{{"title": "кратко", "body": "2 предложения с цифрами", "fix": "конкретное действие", "severity": "high|mid|low", "metric": "число"}}],
  "drills": [{{"title": "название тренировки", "detail": "как делать и сколько"}}]
}}
issues — максимум 4, только те, что реально следуют из цифр. Пиши по-русски, без воды.

ДАННЫЕ:
{data}
"""


def call_llm(report: dict) -> dict | None:
    """Возвращает {summary, score, issues, drills} или None."""
    data = {k: v for k, v in report.items() if k not in ("ai", "warnings")}
    payload = PROMPT.format(data=json.dumps(data, ensure_ascii=False, indent=2))

    provider = None
    if os.getenv("OPENAI_API_KEY"):
        base = os.getenv("OPENAI_BASE_URL", "https://api.openai.com/v1").rstrip("/")
        model = os.getenv("OPENAI_MODEL", "gpt-4o-mini")
        key = os.getenv("OPENAI_API_KEY")
        provider = "openai"
    elif os.getenv("GEMINI_API_KEY"):
        base = "https://generativelanguage.googleapis.com/v1beta/openai"
        model = os.getenv("GEMINI_MODEL", "gemini-2.5-flash")
        key = os.getenv("GEMINI_API_KEY")
        provider = "gemini"
    else:
        return None

    body = json.dumps({
        "model": model,
        "messages": [
            {"role": "system", "content": "Ты строгий, но полезный тренер по CS2. Отвечаешь только JSON."},
            {"role": "user", "content": payload},
        ],
        "temperature": 0.4,
        "response_format": {"type": "json_object"},
    }).encode("utf-8")

    req = urllib.request.Request(
        base + "/chat/completions",
        data=body,
        headers={"Content-Type": "application/json", "Authorization": "Bearer " + key},
        method="POST",
    )

    try:
        with urllib.request.urlopen(req, timeout=90) as resp:
            raw = json.loads(resp.read().decode("utf-8"))
        text = raw["choices"][0]["message"]["content"].strip()
        if text.startswith("```"):
            text = text.strip("`")
            text = text[text.find("{"):]
        ai = json.loads(text)
        ai["provider"] = provider
        ai["model"] = model
        return ai
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", "ignore")[:300]
        print(f"[!] LLM ответил {exc.code}: {detail}", file=sys.stderr)
    except Exception as exc:
        print(f"[!] LLM недоступен: {exc}", file=sys.stderr)
    return None


# --------------------------------------------------------------------------
# Демо-отчёт (--sample): проверка интерфейса без демки
# --------------------------------------------------------------------------

SAMPLE = {
    "generated_at": "2026-11-21T10:00:00Z",
    "player": "Demorix777",
    "demo": "faceit_demorix_mirage.dem",
    "match": {"map": "de_ancient", "score": "11:13", "date": "2026-11-20"},
    "summary": {
        "rounds": 24, "kills": 19, "deaths": 17, "assists": 5,
        "kd": 1.12, "adr": 74.6, "hs_pct": 39.1, "total_damage": 1790,
    },
    "early_deaths": {
        "window_sec": 20.0, "ct_pct": 28.0, "t_pct": 21.0,
        "ct": {"count": 5, "deaths": 18, "pct": 27.8},
        "t": {"count": 4, "deaths": 19, "pct": 21.1},
        "first_blood_deaths": 3,
    },
    "utility": {"bought": 26, "used": 17, "unused_at_death": 9, "damage": 112, "method": "purchased_minus_thrown"},
    "first_shot": {"shots": 214, "hits": 98, "accuracy_pct": 45.8, "hs_pct": 37.8, "method": "weapon_fire->player_hurt (0.35s window)"},
    "economy": {"rounds": 24, "avg_equip_value": 3820, "eco_pct": 12.5, "force_buy_pct": 25.0, "full_buy_pct": 62.5},
    "warnings": [],
}


# --------------------------------------------------------------------------
# CLI
# --------------------------------------------------------------------------

def main() -> None:
    ap = argparse.ArgumentParser(
        description="Разбор демки CS2 → JSON для дашборда ROAD TO 10",
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    ap.add_argument("demo", nargs="?", help="путь к .dem файлу")
    ap.add_argument("--player", default="Demorix777", help="ник игрока внутри демки")
    ap.add_argument("--out", default=None, help="куда сохранить JSON (по умолчанию report.json)")
    ap.add_argument("--llm", default="auto", choices=["auto", "none"], help="auto — вызвать LLM, если есть ключ")
    ap.add_argument("--sample", nargs="?", const="report.json", default=None,
                    help="записать демо-отчёт без демки (для проверки интерфейса)")
    ap.add_argument("--pretty", action="store_true", help="печатать JSON в консоль")
    args = ap.parse_args()

    if args.sample is not None:
        report = dict(SAMPLE)
        report["player"] = args.player
        out = Path(args.sample)
        out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"[ok] демо-отчёт: {out.resolve()}")
        print("     Перетащи этот файл в блок загрузки на вкладке «ИИ-Разбор».")
        return

    if not args.demo:
        ap.print_help()
        fail("укажи .dem файл или используй --sample")

    if not Path(args.demo).exists():
        fail(f"файл не найден: {args.demo}")

    print(f"[*] парсим {args.demo} (игрок: {args.player})")
    started = time.time()
    analysis = DemoAnalysis(args.demo, args.player)
    report = analysis.run()

    if args.llm == "auto":
        print("[*] спрашиваем LLM…")
        ai = call_llm(report)
        if ai:
            report["ai"] = ai
            print(f"[ok] LLM: {ai.get('provider')} / {ai.get('model')}")
        else:
            print("[i] LLM не использован (нет ключа или ошибка) — отчёт останется с расчётами")

    out = Path(args.out or "report.json")
    out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")

    s = report["summary"]
    e = report["early_deaths"]
    u = report["utility"]
    print("\n— ИТОГ —")
    print(f"  карта:            {report['match']['map']}")
    print(f"  K/D/A:            {s['kills']}/{s['deaths']}/{s['assists']}  (K/D {s['kd']})")
    print(f"  ADR / HS%:        {s['adr']} / {s['hs_pct']}%")
    print(f"  ранние смерти:    CT {e['ct_pct']}%  T {e['t_pct']}%")
    print(f"  гранаты:          куплено {u['bought']}, брошено {u['used']}, осталось {u['unused_at_death']}")
    print(f"  урон от гранат:   {u['damage']}")
    print(f"  первый выстрел:   {report['first_shot']['accuracy_pct']}%")
    print(f"\n[ok] {out.resolve()}  ({time.time() - started:.1f} c)")

    if args.pretty:
        print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
