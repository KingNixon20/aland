"""Server-authoritative co-op greenhouse simulation for Terrarium Tycoon.

The ALand server keeps this module free of I/O so it can be unit-tested in
isolation. Persistence and HTTP wrappers live in server.py; this module only
understands plants, environment, upgrades, and co-op actions.

Shared live state is one JSON object per user:
  suncoins, environment, plants[], upgrades, eventLog[], activeHumanAt
"""
from __future__ import annotations

import copy
import random
import re
import time
from typing import Any, Dict, List, Optional, Tuple

# Growth stages: seed → sprout → stems → leaves → bush → buds → flower → fruit
MAX_STAGE = 7
MAX_EVENT_LOG = 20
MAX_PLANTS = 12
SEED_COST = 8
FERTILIZE_COST = 3
UPGRADE_BASE_COST = 40
UPGRADE_COST_STEP = 25
UPGRADE_MAX_LEVEL = 3
PING_COOLDOWN_SEC = 15
# Passive sim runs even when the human is away, but slower so the greenhouse
# does not empty itself between visits.
PASSIVE_RATE = 0.35
ACTIVE_RATE = 1.0

SPECIES = {
    "fern": {
        "label": "Fern",
        "hue": 145,
        "leafCount": 8,
        "branchAngle": 42,
        "blooms": 0,
        "height": 1.05,
        "thirst": 1.15,
        "growthRate": 1.0,
    },
    "monstera": {
        "label": "Monstera",
        "hue": 128,
        "leafCount": 6,
        "branchAngle": 55,
        "blooms": 1,
        "height": 1.25,
        "thirst": 1.0,
        "growthRate": 0.85,
    },
    "succulent": {
        "label": "Succulent",
        "hue": 95,
        "leafCount": 5,
        "branchAngle": 28,
        "blooms": 2,
        "height": 0.7,
        "thirst": 0.55,
        "growthRate": 0.7,
    },
    "bloom": {
        "label": "Bloom",
        "hue": 320,
        "leafCount": 7,
        "branchAngle": 38,
        "blooms": 4,
        "height": 0.95,
        "thirst": 1.05,
        "growthRate": 1.1,
    },
    "vine": {
        "label": "Vine",
        "hue": 110,
        "leafCount": 10,
        "branchAngle": 62,
        "blooms": 1,
        "height": 1.35,
        "thirst": 0.9,
        "growthRate": 0.95,
    },
}
SPECIES_IDS = list(SPECIES.keys())

ACTIONS = {
    "plant_seed",
    "water",
    "mist",
    "fertilize",
    "prune",
    "harvest_seeds",
    "buy_upgrade",
    "set_light_hours",
    "ping_partner",
}

UPGRADES = {
    "autoMisterLevel": {"label": "Auto Mister", "max": UPGRADE_MAX_LEVEL},
    "oxygenFilterLevel": {"label": "Oxygen Filter", "max": UPGRADE_MAX_LEVEL},
    "growLightRigLevel": {"label": "Grow Light Rig", "max": UPGRADE_MAX_LEVEL},
    "nutrientDripLevel": {"label": "Nutrient Drip", "max": UPGRADE_MAX_LEVEL},
}


class TerrariumError(ValueError):
    """Raised when an action cannot be applied to the greenhouse."""


def _clamp(value, low, high):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return low
    if number != number:  # NaN
        return low
    return max(low, min(high, number))


def _now() -> float:
    return time.time()


def _utc_iso(ts: Optional[float] = None) -> str:
    when = ts if ts is not None else _now()
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(when))


def default_environment() -> Dict[str, float]:
    return {
        "lightHours": 12.0,
        "humidity": 55.0,
        "oxygen": 70.0,
        "soilNutrients": 62.0,
        "temperatureF": 72.0,
    }


def default_upgrades() -> Dict[str, int]:
    return {
        "autoMisterLevel": 0,
        "oxygenFilterLevel": 0,
        "growLightRigLevel": 0,
        "nutrientDripLevel": 0,
    }


def default_state() -> Dict[str, Any]:
    return {
        "suncoins": 30,
        "environment": default_environment(),
        "plants": [],
        "upgrades": default_upgrades(),
        "eventLog": [],
        "activeHumanAt": None,
        "lastTickAt": _utc_iso(),
        "totalTended": 0,
        "totalHarvested": 0,
        "pingAt": None,
    }


def _make_genes(species: str, rng: random.Random) -> Dict[str, float]:
    base = SPECIES.get(species, SPECIES["fern"])
    return {
        "leafCount": max(3, min(14, int(base["leafCount"] + rng.randint(-2, 2)))),
        "hue": (base["hue"] + rng.randint(-18, 18)) % 360,
        "branchAngle": max(18, min(78, base["branchAngle"] + rng.randint(-10, 10))),
        "blooms": max(0, min(6, base["blooms"] + rng.randint(-1, 1))),
        "height": round(max(0.55, min(1.55, base["height"] + rng.uniform(-0.12, 0.12))), 2),
    }


def make_plant(species: str, name: str, tended_by: str, rng: Optional[random.Random] = None) -> Dict[str, Any]:
    rng = rng or random.Random()
    species_id = species if species in SPECIES else "fern"
    return {
        "id": f"p{int(_now() * 1000) % 10_000_000}{rng.randint(10, 99)}",
        "species": species_id,
        "name": name,
        "stage": 0,
        "growth": 0.0,
        "hydration": 72.0,
        "nutrition": 70.0,
        "health": 92.0,
        "proceduralGenes": _make_genes(species_id, rng),
        "tendedBy": tended_by,
        "plantedAt": _utc_iso(),
        "lastTendedAt": _utc_iso(),
        "lastTendedBy": tended_by,
        "harvestReady": False,
    }


def push_event(state: Dict[str, Any], actor: str, text: str, kind: str = "tend") -> Dict[str, Any]:
    log = state.setdefault("eventLog", [])
    seq = int(state.get("_eventSeq") or 0) + 1
    state["_eventSeq"] = seq
    entry = {
        "id": f"e{seq}-{int(_now() * 1000) % 1_000_000}",
        "at": _utc_iso(),
        "actor": actor,
        "text": text[:220],
        "kind": kind,
    }
    log.append(entry)
    if len(log) > MAX_EVENT_LOG:
        del log[: len(log) - MAX_EVENT_LOG]
    return entry


def _plant_index(state: Dict[str, Any], target_id: Optional[str]) -> int:
    plants = state.get("plants") or []
    if not target_id:
        if len(plants) == 1:
            return 0
        raise TerrariumError("targetId is required when more than one plant is in the greenhouse")
    for index, plant in enumerate(plants):
        if plant.get("id") == target_id:
            return index
    raise TerrariumError(f"no plant named {target_id}")


def _upgrade_cost(level: int) -> int:
    return UPGRADE_BASE_COST + UPGRADE_COST_STEP * max(0, level)


def _resource_score(plant: Dict[str, Any], env: Dict[str, float]) -> float:
    hydration = _clamp(plant.get("hydration"), 0, 100)
    nutrition = _clamp(plant.get("nutrition"), 0, 100)
    light = _clamp(env.get("lightHours"), 0, 24)
    oxygen = _clamp(env.get("oxygen"), 0, 100)
    # Ideal light is 10–16h; oxygen wants to stay above 55.
    light_score = 100.0 - abs(light - 13.0) * 5.5
    oxygen_score = oxygen
    return min(hydration, nutrition, light_score, oxygen_score)


def _stage_for_growth(growth: float) -> int:
    # 0–100 growth maps onto eight visible stages.
    if growth <= 0:
        return 0
    return max(0, min(MAX_STAGE, int(growth // (100 / MAX_STAGE))))


def apply_action(
    state: Dict[str, Any],
    actor: str,
    action: str,
    target_id: Optional[str] = None,
    value: Any = None,
    rng: Optional[random.Random] = None,
) -> Dict[str, Any]:
    """Apply one co-op action and return a compact result for the UI / MCP."""
    actor = "theo" if str(actor or "").lower() in ("theo", "agent", "aland") else "human"
    action = str(action or "").strip().lower()
    if action not in ACTIONS:
        raise TerrariumError(f"unknown action: {action}")
    rng = rng or random.Random()
    coins = int(state.get("suncoins") or 0)
    env = state.setdefault("environment", default_environment())
    upgrades = state.setdefault("upgrades", default_upgrades())
    plants = state.setdefault("plants", [])
    actor_label = "Theo" if actor == "theo" else "You"

    if action == "plant_seed":
        if len(plants) >= MAX_PLANTS:
            raise TerrariumError("the greenhouse is full")
        if coins < SEED_COST:
            raise TerrariumError(f"not enough suncoins (need {SEED_COST})")
        species = str(value or "fern").strip().lower()
        if species not in SPECIES:
            species = SPECIES_IDS[rng.randrange(len(SPECIES_IDS))]
        used = {str(p.get("name") or "") for p in plants}
        base = SPECIES[species]["label"]
        name = f"{base} #{len(plants) + 1}"
        suffix = 2
        while name in used:
            name = f"{base} #{len(plants) + suffix}"
            suffix += 1
        plant = make_plant(species, name, actor, rng)
        plants.append(plant)
        coins -= SEED_COST
        state["suncoins"] = coins
        state["totalTended"] = int(state.get("totalTended") or 0) + 1
        event = push_event(state, actor, f"{actor_label} planted {name}", "plant")
        return {"ok": True, "action": action, "plant": plant, "suncoins": coins, "event": event}

    if action == "ping_partner":
        state["pingAt"] = _utc_iso()
        event = push_event(state, actor, f"{actor_label} pinged the greenhouse partner", "ping")
        return {"ok": True, "action": action, "event": event, "pingAt": state["pingAt"]}

    # Room-level actions do not need a plant target.
    if action == "buy_upgrade":
        key = str(value or "").strip()
        if key not in UPGRADES:
            raise TerrariumError(f"unknown upgrade: {key}")
        level = int(upgrades.get(key) or 0)
        if level >= UPGRADE_MAX_LEVEL:
            raise TerrariumError(f"{UPGRADES[key]['label']} is already maxed")
        cost = _upgrade_cost(level)
        if coins < cost:
            raise TerrariumError(f"not enough suncoins (need {cost})")
        upgrades[key] = level + 1
        coins -= cost
        state["suncoins"] = coins
        event = push_event(state, actor, f"{actor_label} upgraded {UPGRADES[key]['label']} to level {level + 1}", "upgrade")
        return {"ok": True, "action": action, "upgrade": key, "level": level + 1, "cost": cost, "suncoins": coins, "event": event}

    if action == "set_light_hours":
        hours = _clamp(value, 0, 24)
        env["lightHours"] = round(hours, 1)
        event = push_event(state, actor, f"{actor_label} set grow lights to {env['lightHours']:g}h", "light")
        return {"ok": True, "action": action, "lightHours": env["lightHours"], "event": event}

    index = _plant_index(state, target_id)
    plant = plants[index]

    if action == "water":
        gain = 28.0
        plant["hydration"] = _clamp(plant.get("hydration", 0) + gain, 0, 100)
        plant["health"] = _clamp(plant.get("health", 0) + 2.0, 0, 100)
        plant["lastTendedAt"] = _utc_iso()
        plant["lastTendedBy"] = actor
        state["totalTended"] = int(state.get("totalTended") or 0) + 1
        event = push_event(state, actor, f"{actor_label} watered {plant['name']} (+{int(gain)}% hydration)", "water")
        return {"ok": True, "action": action, "plantId": plant["id"], "hydration": plant["hydration"], "event": event}

    if action == "mist":
        gain = 16.0
        env["humidity"] = _clamp(env.get("humidity", 0) + 12.0, 0, 100)
        plant["hydration"] = _clamp(plant.get("hydration", 0) + gain, 0, 100)
        plant["health"] = _clamp(plant.get("health", 0) + 3.0, 0, 100)
        plant["lastTendedAt"] = _utc_iso()
        plant["lastTendedBy"] = actor
        state["totalTended"] = int(state.get("totalTended") or 0) + 1
        event = push_event(state, actor, f"{actor_label} misted {plant['name']} (+{int(gain)}% hydration)", "mist")
        return {"ok": True, "action": action, "plantId": plant["id"], "hydration": plant["hydration"], "humidity": env["humidity"], "event": event}

    if action == "fertilize":
        if coins < FERTILIZE_COST:
            raise TerrariumError(f"not enough suncoins (need {FERTILIZE_COST})")
        plant["nutrition"] = _clamp(plant.get("nutrition", 0) + 32.0, 0, 100)
        plant["health"] = _clamp(plant.get("health", 0) + 4.0, 0, 100)
        plant["lastTendedAt"] = _utc_iso()
        plant["lastTendedBy"] = actor
        coins -= FERTILIZE_COST
        state["suncoins"] = coins
        state["totalTended"] = int(state.get("totalTended") or 0) + 1
        event = push_event(state, actor, f"{actor_label} fertilized {plant['name']}", "feed")
        return {"ok": True, "action": action, "plantId": plant["id"], "nutrition": plant["nutrition"], "suncoins": coins, "event": event}

    if action == "prune":
        plant["health"] = _clamp(plant.get("health", 0) + 10.0, 0, 100)
        plant["growth"] = _clamp(plant.get("growth", 0) + 3.0, 0, 100)
        plant["lastTendedAt"] = _utc_iso()
        plant["lastTendedBy"] = actor
        state["totalTended"] = int(state.get("totalTended") or 0) + 1
        event = push_event(state, actor, f"{actor_label} pruned {plant['name']}", "prune")
        return {"ok": True, "action": action, "plantId": plant["id"], "health": plant["health"], "event": event}

    if action == "harvest_seeds":
        if int(plant.get("stage") or 0) < 5 and not plant.get("harvestReady"):
            raise TerrariumError(f"{plant['name']} is not ready to harvest")
        reward = 12 + int(plant.get("growth", 0) // 12) + (3 if plant.get("health", 0) >= 80 else 0)
        coins += reward
        plant["harvestReady"] = False
        plant["growth"] = _clamp(plant.get("growth", 0) * 0.55, 0, 100)
        plant["stage"] = _stage_for_growth(plant["growth"])
        plant["lastTendedAt"] = _utc_iso()
        plant["lastTendedBy"] = actor
        state["suncoins"] = coins
        state["totalHarvested"] = int(state.get("totalHarvested") or 0) + 1
        event = push_event(state, actor, f"{actor_label} harvested seeds from {plant['name']} (+{reward} suncoins)", "harvest")
        return {"ok": True, "action": action, "plantId": plant["id"], "reward": reward, "suncoins": coins, "event": event}

    raise TerrariumError(f"unhandled action: {action}")


def tick(state: Dict[str, Any], dt_seconds: float) -> Dict[str, Any]:
    """Advance passive growth. `dt` is clamped so a suspended tab cannot nuke the greenhouse."""
    if not isinstance(state, dict):
        return default_state()
    try:
        dt = float(dt_seconds)
    except (TypeError, ValueError):
        dt = 0.0
    dt = max(0.0, min(dt, 60.0))  # hard clamp: never simulate more than a minute per call
    if dt <= 0:
        state["lastTickAt"] = _utc_iso()
        return {"advancedSec": 0.0, "plantsChanged": 0, "suncoinsDelta": 0, "alerts": []}

    # Scale time while the human is away so the greenhouse drifts, not dies.
    active_until = state.get("activeHumanAt")
    now = _now()
    try:
        active_ts = float(active_until) if active_until else 0.0
    except (TypeError, ValueError):
        active_ts = 0.0
    rate = ACTIVE_RATE if active_ts and (now - active_ts) < 90 else PASSIVE_RATE
    sim_dt = dt * rate

    env = state.setdefault("environment", default_environment())
    upgrades = state.setdefault("upgrades", default_upgrades())
    plants = state.setdefault("plants", [])
    alerts: List[str] = []
    plants_changed = 0
    coins_delta = 0

    # Upgrades passively stabilize the room.
    mister = int(upgrades.get("autoMisterLevel") or 0)
    oxygen_filter = int(upgrades.get("oxygenFilterLevel") or 0)
    grow_lights = int(upgrades.get("growLightRigLevel") or 0)
    drip = int(upgrades.get("nutrientDripLevel") or 0)

    env["humidity"] = _clamp(env.get("humidity", 0) + (0.35 * mister - 0.12) * sim_dt, 5, 100)
    env["oxygen"] = _clamp(env.get("oxygen", 0) + (0.22 * oxygen_filter - 0.08 - 0.02 * max(0, len(plants) - 3)) * sim_dt, 10, 100)
    env["soilNutrients"] = _clamp(env.get("soilNutrients", 0) + (0.18 * drip - 0.05) * sim_dt, 0, 100)
    # Lights nudge effective photoperiod toward the target without exceeding 24h.
    if grow_lights and env.get("lightHours", 0) < 12:
        env["lightHours"] = _clamp(env.get("lightHours", 0) + 0.02 * grow_lights * sim_dt, 0, 24)

    for plant in plants:
        if not isinstance(plant, dict):
            continue
        before = (plant.get("growth"), plant.get("health"), plant.get("hydration"), plant.get("nutrition"))
        thirst = SPECIES.get(plant.get("species"), SPECIES["fern"])["thirst"]
        growth_rate = SPECIES.get(plant.get("species"), SPECIES["fern"])["growthRate"]

        # Resource drain is per-second of simulated time (already rate-scaled).
        plant["hydration"] = _clamp(float(plant.get("hydration", 0)) - 0.028 * thirst * (1.0 - 0.12 * mister) * sim_dt, 0, 100)
        plant["nutrition"] = _clamp(float(plant.get("nutrition", 0)) - 0.018 * (1.0 - 0.15 * drip) * sim_dt, 0, 100)

        score = _resource_score(plant, env)
        if score < 35:
            plant["health"] = _clamp(float(plant.get("health", 0)) - 0.03 * (35 - score) / 10 * sim_dt, 0, 100)
        elif score > 55:
            plant["health"] = _clamp(float(plant.get("health", 0)) + 0.012 * sim_dt, 0, 100)

        # Growth only when healthy and resourced.
        health = float(plant.get("health", 0))
        if health > 25 and score > 28:
            growth_gain = 0.045 * growth_rate * (score / 70.0) * (health / 100.0) * sim_dt
            # Tiny passive coin drip from healthy plants.
            if health >= 70 and score >= 55:
                coin_gain = 0.01 * sim_dt
                coins_delta += coin_gain
            plant["growth"] = _clamp(float(plant.get("growth", 0)) + growth_gain, 0, 100)
        plant["stage"] = _stage_for_growth(float(plant.get("growth", 0)))
        plant["harvestReady"] = int(plant.get("stage") or 0) >= 5 and float(plant.get("health", 0)) >= 55

        if float(plant.get("hydration", 0)) < 22:
            alerts.append(f"{plant.get('name')} is thirsty")
        if float(plant.get("nutrition", 0)) < 22:
            alerts.append(f"{plant.get('name')} needs nutrients")
        if float(plant.get("health", 0)) < 35:
            alerts.append(f"{plant.get('name')} is looking wilted")

        after = (plant.get("growth"), plant.get("health"), plant.get("hydration"), plant.get("nutrition"))
        if before != after:
            plants_changed += 1

    if coins_delta:
        state["suncoins"] = int(round((state.get("suncoins") or 0) + coins_delta))
    state["lastTickAt"] = _utc_iso()
    return {
        "advancedSec": round(sim_dt, 3),
        "plantsChanged": plants_changed,
        "suncoinsDelta": coins_delta,
        "alerts": alerts[:6],
    }


def mark_human_active(state: Dict[str, Any], at: Optional[float] = None) -> None:
    state["activeHumanAt"] = float(at if at is not None else _now())


def compact_summary(state: Dict[str, Any]) -> Dict[str, Any]:
    """Compact JSON for `terrarium_inspect` — plant vitals, alerts, coins, recent human actions."""
    if not isinstance(state, dict):
        state = default_state()
    env = state.get("environment") or default_environment()
    plants = []
    alerts: List[str] = []
    for plant in state.get("plants") or []:
        if not isinstance(plant, dict):
            continue
        hydration = _clamp(plant.get("hydration"), 0, 100)
        nutrition = _clamp(plant.get("nutrition"), 0, 100)
        health = _clamp(plant.get("health"), 0, 100)
        plants.append({
            "id": plant.get("id"),
            "name": plant.get("name"),
            "species": plant.get("species"),
            "stage": int(plant.get("stage") or 0),
            "growth": round(float(plant.get("growth") or 0), 1),
            "hydration": round(hydration, 1),
            "nutrition": round(nutrition, 1),
            "health": round(health, 1),
            "harvestReady": bool(plant.get("harvestReady")),
            "tendedBy": plant.get("tendedBy"),
        })
        if hydration < 25:
            alerts.append(f"{plant.get('name')}: low hydration ({int(hydration)}%)")
        if nutrition < 25:
            alerts.append(f"{plant.get('name')}: low nutrition ({int(nutrition)}%)")
        if health < 40:
            alerts.append(f"{plant.get('name')}: wilting (health {int(health)})")
    if _clamp(env.get("oxygen"), 0, 100) < 45:
        alerts.append(f"oxygen is low ({int(env.get('oxygen') or 0)}%)")
    if _clamp(env.get("humidity"), 0, 100) < 30:
        alerts.append(f"humidity is low ({int(env.get('humidity') or 0)}%)")

    recent = []
    for entry in (state.get("eventLog") or [])[-8:]:
        if isinstance(entry, dict):
            recent.append({
                "at": entry.get("at"),
                "actor": entry.get("actor"),
                "text": entry.get("text"),
            })

    human_actions = [e for e in recent if e.get("actor") == "human"][-4:]
    upgrades = state.get("upgrades") or default_upgrades()
    return {
        "suncoins": int(state.get("suncoins") or 0),
        "environment": {
            "lightHours": _clamp(env.get("lightHours"), 0, 24),
            "humidity": round(_clamp(env.get("humidity"), 0, 100), 1),
            "oxygen": round(_clamp(env.get("oxygen"), 0, 100), 1),
            "soilNutrients": round(_clamp(env.get("soilNutrients"), 0, 100), 1),
            "temperatureF": round(_clamp(env.get("temperatureF"), 40, 100), 1),
        },
        "plants": plants,
        "plantCount": len(plants),
        "upgrades": {
            "autoMisterLevel": int(upgrades.get("autoMisterLevel") or 0),
            "oxygenFilterLevel": int(upgrades.get("oxygenFilterLevel") or 0),
            "growLightRigLevel": int(upgrades.get("growLightRigLevel") or 0),
            "nutrientDripLevel": int(upgrades.get("nutrientDripLevel") or 0),
        },
        "alerts": alerts[:8],
        "recentEvents": recent,
        "recentHumanActions": human_actions,
        "eventLog": list(state.get("eventLog") or [])[-MAX_EVENT_LOG:],
        "activeHumanAt": state.get("activeHumanAt"),
        "species": [
            {"id": key, "label": SPECIES[key]["label"]}
            for key in SPECIES_IDS
        ],
    }


def public_state(state: Dict[str, Any], include_alerts: bool = True) -> Dict[str, Any]:
    """Full state for GET /api/apps/terrarium-tycoon/state (canvas + dock)."""
    summary = compact_summary(state)
    payload = {
        "suncoins": summary["suncoins"],
        "environment": summary["environment"],
        "plants": summary["plants"],
        "upgrades": summary["upgrades"],
        "eventLog": summary["eventLog"],
        "activeHumanAt": summary.get("activeHumanAt"),
        "species": summary["species"],
        "upgradeCatalog": [
            {
                "id": key,
                "label": meta["label"],
                "level": summary["upgrades"].get(key, 0),
                "max": meta["max"],
                "cost": _upgrade_cost(summary["upgrades"].get(key, 0)),
            }
            for key, meta in UPGRADES.items()
        ],
        "seedCost": SEED_COST,
        "fertilizeCost": FERTILIZE_COST,
        "maxPlants": MAX_PLANTS,
        "totalTended": int((state or {}).get("totalTended") or 0),
        "totalHarvested": int((state or {}).get("totalHarvested") or 0),
    }
    if include_alerts:
        payload["alerts"] = summary["alerts"]
    return payload


def validate_action_payload(actor: str, action: str, target_id: Optional[str], value: Any) -> Tuple[str, Optional[str], Any]:
    action = str(action or "").strip().lower()
    if action not in ACTIONS:
        raise TerrariumError(f"unknown action: {action}")
    actor_norm = "theo" if str(actor or "").lower() in ("theo", "agent", "aland") else "human"
    target = str(target_id).strip() if target_id else None
    return actor_norm, target, value
