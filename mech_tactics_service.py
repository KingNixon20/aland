"""Mech Tactics: Ricochet — simultaneous-turn mech duel simulation.

Both players secretly queue 3 commands, then the engine resolves steps 1-2-3
deterministically: movement first, shields second, bouncing shells last. The
same arena, starting state, and locked queues always produce the same
`lastRoundReplay` frames, which the phone client plays back on canvas.
"""
import random
import uuid

GRID_W = 9
GRID_H = 11
MAX_HP = 3
DEFAULT_STEPS = 3
MIN_STEPS = 2
MAX_STEPS = 6
MAX_BOUNCES = 3
MAX_ROUND = 12
MAX_HISTORY = 40

DIRS = ("N", "E", "S", "W")
DIR_VECTORS = {"N": (0, -1), "E": (1, 0), "S": (0, 1), "W": (-1, 0)}
DIR_LEFT = {"N": "W", "W": "S", "S": "E", "E": "N"}
DIR_RIGHT = {"N": "E", "E": "S", "S": "W", "W": "N"}

COMMANDS = (
    "MOVE_FORWARD", "TURN_LEFT", "TURN_RIGHT", "STRAFE_LEFT",
    "STRAFE_RIGHT", "FIRE_SHELL", "RAISE_SHIELD", "DASH",
)
MOVE_COMMANDS = {"MOVE_FORWARD", "STRAFE_LEFT", "STRAFE_RIGHT", "DASH"}
TURN_COMMANDS = {"TURN_LEFT", "TURN_RIGHT"}

TILE_EMPTY = "empty"
TILE_WALL = "wall"
TILE_MIRROR = "mirror"
TILE_CRATE = "crate"
TILE_HAZARD = "hazard"

ACTORS = ("human", "theo")


class MechError(ValueError):
    """Raised for invalid queues, actors, or match transitions."""


def _in_bounds(x, y):
    return 0 <= x < GRID_W and 0 <= y < GRID_H


def _mirror_reflect(slash, dx, dy):
    # `/` bounces E<->N and S<->W; `\` bounces E<->S and N<->W.
    if slash == "/":
        return (-dy, -dx)
    return (dy, dx)


def _mirror_for(grid, x, y):
    for mirror in grid["mirrors"]:
        if mirror["x"] == x and mirror["y"] == y:
            return mirror
    return None


def _tile_at(grid, x, y):
    if not _in_bounds(x, y):
        return "void"
    if [x, y] in grid["walls"]:
        return TILE_WALL
    if _mirror_for(grid, x, y):
        return TILE_MIRROR
    if [x, y] in grid["crates"]:
        return TILE_CRATE
    return TILE_EMPTY


def _mech_at(state, x, y, exclude=None):
    for actor in ACTORS:
        if actor == exclude:
            continue
        mech = state["humanMech"] if actor == "human" else state["theoMech"]
        if mech["hp"] > 0 and mech["x"] == x and mech["y"] == y:
            return actor
    return None


def _symmetric(x, y):
    return (GRID_W - 1 - x, GRID_H - 1 - y)


def _symmetric_is_free(grid, x, y, reserved):
    sx, sy = _symmetric(x, y)
    if (sx, sy) in reserved or (x, y) in reserved:
        return False
    return _tile_at(grid, sx, sy) == TILE_EMPTY and _tile_at(grid, x, y) == TILE_EMPTY


def generate_arena(seed=None):
    """Build a 180-degree-symmetric arena so both duelists fight on equal ground."""
    rng = random.Random(seed if seed is not None else uuid.uuid4().int)
    grid = {"width": GRID_W, "height": GRID_H, "walls": [], "mirrors": [], "crates": [], "hazards": [], "pickups": []}
    starts = {(4, 9), (4, 1), (4, 8), (4, 2)}
    reserved = set(starts)
    for sx, sy in list(starts):
        reserved.add(_symmetric(sx, sy))
    candidates = [
        (x, y)
        for x in range(GRID_W)
        for y in range(GRID_H)
        if (x, y) not in reserved and abs(y - 5) <= 4
    ]
    rng.shuffle(candidates)
    # Counts are symmetric pairs: one placement stamps the tile and its
    # 180-degree twin, keeping the arena fair for both duelists. Walls stay
    # off the central fire lane so a standoff can always be broken.
    placements = {"mirror": 3, "crate": 3, "wall": 2, "hazard": 1, "pickup": 1}
    mirror_slashes = ["/", "\\"]
    mirror_index = 0
    for kind, count in placements.items():
        placed = 0
        for cell in candidates:
            if placed >= count:
                break
            x, y = cell
            if kind == "wall" and x == GRID_W // 2 and 2 <= y <= GRID_H - 3:
                continue
            if not _symmetric_is_free(grid, x, y, reserved):
                continue
            if kind == "mirror":
                slash = mirror_slashes[mirror_index % 2]
                mirror_index += 1
                grid["mirrors"].append({"x": x, "y": y, "slash": slash})
                sx, sy = _symmetric(x, y)
                if (sx, sy) != (x, y):
                    grid["mirrors"].append({"x": sx, "y": sy, "slash": slash})
            elif kind == "crate":
                grid["crates"].append([x, y])
                sx, sy = _symmetric(x, y)
                if (sx, sy) != (x, y):
                    grid["crates"].append([sx, sy])
            elif kind == "wall":
                grid["walls"].append([x, y])
                sx, sy = _symmetric(x, y)
                if (sx, sy) != (x, y):
                    grid["walls"].append([sx, sy])
            elif kind == "hazard":
                grid["hazards"].append([x, y])
                sx, sy = _symmetric(x, y)
                if (sx, sy) != (x, y):
                    grid["hazards"].append([sx, sy])
            elif kind == "pickup":
                grid["pickups"].append({"x": x, "y": y, "kind": "repair"})
                sx, sy = _symmetric(x, y)
                if (sx, sy) != (x, y):
                    grid["pickups"].append({"x": sx, "y": sy, "kind": "repair"})
            reserved.add((x, y))
            reserved.add(_symmetric(x, y))
            placed += 1
    grid["crates"].sort()
    grid["walls"].sort()
    grid["hazards"].sort()
    grid["mirrors"].sort(key=lambda m: (m["y"], m["x"]))
    grid["pickups"].sort(key=lambda p: (p["y"], p["x"]))
    return grid


def normalize_steps(steps):
    try:
        steps = int(steps)
    except (TypeError, ValueError):
        return DEFAULT_STEPS
    return max(MIN_STEPS, min(MAX_STEPS, steps))


def new_state(seed=None, steps=DEFAULT_STEPS):
    grid = generate_arena(seed)
    return {
        "matchId": uuid.uuid4().hex[:12],
        "roundNumber": 1,
        "phase": "planning",
        "winner": None,
        "stepsPerRound": normalize_steps(steps),
        "grid": grid,
        "humanMech": {"x": 4, "y": 9, "dir": "N", "hp": MAX_HP, "shieldActive": False, "lockedQueue": None, "banter": ""},
        "theoMech": {"x": 4, "y": 1, "dir": "S", "hp": MAX_HP, "shieldActive": False, "lockedQueue": None, "trashTalk": ""},
        "lastRoundReplay": None,
        "history": [],
        "stats": {"humanWins": 0, "theoWins": 0, "draws": 0},
    }


def validate_queue(queue, steps=DEFAULT_STEPS):
    steps = normalize_steps(steps)
    if not isinstance(queue, (list, tuple)) or len(queue) != steps:
        raise MechError(f"queue must be exactly {steps} commands")
    cleaned = []
    for command in queue:
        name = str(command or "").strip().upper()
        if name not in COMMANDS:
            raise MechError(f"unknown command: {command}")
        cleaned.append(name)
    return cleaned


def _mech_for(state, actor):
    if actor == "human":
        return state["humanMech"]
    if actor == "theo":
        return state["theoMech"]
    raise MechError("actor must be human or theo")


def _other(actor):
    return "theo" if actor == "human" else "human"


def _plan_movement(state, actor, command):
    """Compute one mech's step movement without mutating anything."""
    mech = _mech_for(state, actor)
    event = {
        "actor": actor, "kind": "idle", "from": [mech["x"], mech["y"]],
        "to": [mech["x"], mech["y"]], "dirBefore": mech["dir"], "dirAfter": mech["dir"],
        "brokeCrate": False, "blocked": False, "breaks": [],
    }
    if mech["hp"] <= 0 or command in ("FIRE_SHELL", "RAISE_SHIELD"):
        return event
    grid = state["grid"]
    if command in TURN_COMMANDS:
        event["kind"] = "turn"
        event["dirAfter"] = DIR_LEFT[mech["dir"]] if command == "TURN_LEFT" else DIR_RIGHT[mech["dir"]]
        return event

    dx, dy = DIR_VECTORS[mech["dir"]]
    if command == "STRAFE_LEFT":
        dx, dy = DIR_VECTORS[DIR_LEFT[mech["dir"]]]
    elif command == "STRAFE_RIGHT":
        dx, dy = DIR_VECTORS[DIR_RIGHT[mech["dir"]]]

    x, y = mech["x"], mech["y"]
    if command == "DASH":
        event["kind"] = "dash"
        for _ in range(2):
            nx, ny = x + dx, y + dy
            if not _in_bounds(nx, ny):
                break
            tile = _tile_at(grid, nx, ny)
            if tile == TILE_CRATE:
                event["breaks"].append([nx, ny])
                event["brokeCrate"] = True
            elif tile in (TILE_WALL, TILE_MIRROR):
                break
            x, y = nx, ny
        event["to"] = [x, y]
    else:
        event["kind"] = "move"
        nx, ny = x + dx, y + dy
        if _in_bounds(nx, ny) and _tile_at(grid, nx, ny) in (TILE_EMPTY, TILE_HAZARD):
            x, y = nx, ny
        else:
            event["blocked"] = True
        event["to"] = [x, y]
    return event


def _commit_movement(state, plan, other_target):
    """Apply a planned move once both destinations are known (simultaneous).

    `other_target` is the rival's planned tile (or None when it holds still);
    both plans are checked against each other so neither mech can step into a
    tile the other is also claiming.
    """
    mech = _mech_for(state, plan["actor"])
    if mech["hp"] <= 0 or plan["kind"] in ("idle", "turn"):
        if plan["kind"] == "turn" and mech["hp"] > 0:
            mech["dir"] = plan["dirAfter"]
        return plan
    target = tuple(plan["to"])
    other = _mech_for(state, _other(plan["actor"]))
    occupied = tuple(other_target) if other_target is not None else (other["x"], other["y"])
    if target == occupied and target != tuple(plan["from"]):
        plan["blocked"] = True
        plan["to"] = list(plan["from"])
        return plan
    if plan["kind"] == "move" and target == tuple(plan["from"]):
        plan["blocked"] = True
        return plan
    grid = state["grid"]
    for crate in plan["breaks"]:
        if crate in grid["crates"]:
            grid["crates"].remove(crate)
    mech["x"], mech["y"] = plan["to"]
    return plan


def _apply_tile_effects(state, actor, step_events):
    """Hazards sting, pickups heal — both resolve with movement, before shields."""
    mech = _mech_for(state, actor)
    if mech["hp"] <= 0:
        return
    grid = state["grid"]
    x, y = mech["x"], mech["y"]
    if [x, y] in grid["hazards"]:
        mech["hp"] -= 1
        step_events.append({"actor": actor, "amount": 1, "source": "hazard", "hpAfter": mech["hp"]})
    for pickup in list(grid["pickups"]):
        if pickup["x"] == x and pickup["y"] == y:
            grid["pickups"].remove(pickup)
            if mech["hp"] < MAX_HP:
                mech["hp"] += 1
            step_events.append({"actor": actor, "amount": -1, "source": "pickup", "hpAfter": mech["hp"]})


def _trace_shell(state, actor):
    """Walk a shell from the muzzle tile, bouncing off mirrors up to MAX_BOUNCES."""
    mech = _mech_for(state, actor)
    grid = state["grid"]
    dx, dy = DIR_VECTORS[mech["dir"]]
    origin = [mech["x"], mech["y"]]
    points = [list(origin)]
    x, y = mech["x"] + dx, mech["y"] + dy
    bounces = []
    hit = None
    destroyed = None
    bounced = 0
    for _ in range(GRID_W * GRID_H):
        if not _in_bounds(x, y):
            break
        points.append([x, y])
        tile = _tile_at(grid, x, y)
        if tile == TILE_WALL:
            break
        if tile == TILE_CRATE:
            grid["crates"].remove([x, y])
            destroyed = [x, y]
            break
        if tile == TILE_MIRROR:
            mirror = _mirror_for(grid, x, y)
            if bounced >= MAX_BOUNCES:
                break
            dx, dy = _mirror_reflect(mirror["slash"], dx, dy)
            bounces.append({"x": x, "y": y, "slash": mirror["slash"]})
            bounced += 1
            x, y = x + dx, y + dy
            continue
        victim = _mech_at(state, x, y)
        if victim:
            hit = victim
            break
        x, y = x + dx, y + dy
    return {
        "actor": actor,
        "origin": origin,
        "points": points,
        "bounces": bounces,
        "hit": hit,
        "destroyedCrate": destroyed,
    }


def _apply_projectiles(state, shells, damage_events):
    # Human shells resolve before Theo's so double-hits stay deterministic.
    for shell in shells:
        victim = shell["hit"]
        if not victim:
            continue
        target = _mech_for(state, victim)
        if target["hp"] <= 0:
            continue
        if target["shieldActive"]:
            target["shieldActive"] = False
            shell["shielded"] = True
            continue
        target["hp"] -= 1
        shell["shielded"] = False
        damage_events.append({
            "actor": victim, "amount": 1, "source": shell["actor"],
            "hpAfter": target["hp"], "shielded": False,
        })


def _step_frame(state, step, commands, movement_events, damage_events, shields):
    human = state["humanMech"]
    theo = state["theoMech"]
    return {
        "step": step,
        "commands": dict(commands),
        "moves": movement_events,
        "shields": shields,
        "damage": damage_events,
        "hp": {"human": human["hp"], "theo": theo["hp"]},
        "shieldsAfter": {"human": human["shieldActive"], "theo": theo["shieldActive"]},
    }


def resolve_round(state):
    """Run steps 1-2-3 and store the replay. Mutates state in place."""
    if state.get("phase") != "planning":
        raise MechError("round already resolved")
    human = state["humanMech"]
    theo = state["theoMech"]
    if not human["lockedQueue"] or not theo["lockedQueue"]:
        raise MechError("both mechs must lock a queue first")
    state["phase"] = "resolving"
    commands = {"human": list(human["lockedQueue"]), "theo": list(theo["lockedQueue"])}
    start = {
        "human": {"x": human["x"], "y": human["y"], "dir": human["dir"], "hp": human["hp"]},
        "theo": {"x": theo["x"], "y": theo["y"], "dir": theo["dir"], "hp": theo["hp"]},
    }
    steps = []
    match_over = False
    step_count = normalize_steps(state.get("stepsPerRound", DEFAULT_STEPS))
    for index in range(step_count):
        if match_over:
            break
        step = index + 1
        human_cmd = commands["human"][index]
        theo_cmd = commands["theo"][index]
        # 1. Movement resolves for both mechs at once, then tile effects.
        human_plan = _plan_movement(state, "human", human_cmd)
        theo_plan = _plan_movement(state, "theo", theo_cmd)
        human_target = None if human_plan["kind"] == "idle" else tuple(human_plan["to"])
        theo_target = None if theo_plan["kind"] == "idle" else tuple(theo_plan["to"])
        movement_events = [
            _commit_movement(state, human_plan, theo_target),
            _commit_movement(state, theo_plan, human_target),
        ]
        damage_events = []
        _apply_tile_effects(state, "human", damage_events)
        _apply_tile_effects(state, "theo", damage_events)
        # 2. Shields raise after movement so a raised shield blocks this step's shells.
        shields = []
        for actor, command in (("human", human_cmd), ("theo", theo_cmd)):
            mech = _mech_for(state, actor)
            mech["shieldActive"] = command == "RAISE_SHIELD" and mech["hp"] > 0
            if mech["shieldActive"]:
                shields.append({"actor": actor, "raised": True})
        # 3. Shells fly and bounce after every mech has settled.
        shells = []
        for actor, command in (("human", human_cmd), ("theo", theo_cmd)):
            mech = _mech_for(state, actor)
            if command == "FIRE_SHELL" and mech["hp"] > 0:
                shell = _trace_shell(state, actor)
                shells.append(shell)
                if shell.get("destroyedCrate"):
                    movement_events.append({
                        "actor": actor, "kind": "shell_crate",
                        "from": shell["origin"], "to": shell["destroyedCrate"],
                        "dirBefore": mech["dir"], "dirAfter": mech["dir"],
                        "brokeCrate": True, "blocked": False,
                    })
        _apply_projectiles(state, shells, damage_events)
        for shell in shells:
            shell.setdefault("shielded", False)
        frame = _step_frame(state, step, {"human": human_cmd, "theo": theo_cmd}, movement_events, damage_events, shields)
        frame["projectiles"] = shells
        steps.append(frame)
        if human["hp"] <= 0 or theo["hp"] <= 0:
            match_over = True
            if human["hp"] <= 0 and theo["hp"] <= 0:
                state["winner"] = None
            elif theo["hp"] <= 0:
                state["winner"] = "human"
            else:
                state["winner"] = "theo"
            break
        human["shieldActive"] = False
        theo["shieldActive"] = False

    if not match_over and state["roundNumber"] >= MAX_ROUND:
        match_over = True
        if human["hp"] > theo["hp"]:
            state["winner"] = "human"
        elif theo["hp"] > human["hp"]:
            state["winner"] = "theo"
        else:
            state["winner"] = None

    finished = match_over
    replay = {
        "round": state["roundNumber"],
        "start": start,
        "steps": steps,
        "end": {
            "human": {"x": human["x"], "y": human["y"], "dir": human["dir"], "hp": human["hp"]},
            "theo": {"x": theo["x"], "y": theo["y"], "dir": theo["dir"], "hp": theo["hp"]},
        },
        "commands": commands,
        "winner": state["winner"],
        "taunt": theo.get("trashTalk") or "",
        "banter": human.get("banter") or "",
    }
    state["lastRoundReplay"] = replay
    state["history"].append({
        "round": state["roundNumber"],
        "humanQueue": commands["human"],
        "theoQueue": commands["theo"],
        "taunt": replay["taunt"],
        "banter": replay["banter"],
        "humanHp": human["hp"],
        "theoHp": theo["hp"],
        "winner": state["winner"] if finished else None,
    })
    if len(state["history"]) > MAX_HISTORY:
        del state["history"][: len(state["history"]) - MAX_HISTORY]

    if finished:
        state["phase"] = "finished"
        stats = state.setdefault("stats", {"humanWins": 0, "theoWins": 0, "draws": 0})
        if state["winner"] == "human":
            stats["humanWins"] = stats.get("humanWins", 0) + 1
        elif state["winner"] == "theo":
            stats["theoWins"] = stats.get("theoWins", 0) + 1
        else:
            stats["draws"] = stats.get("draws", 0) + 1
    else:
        state["phase"] = "planning"
        state["roundNumber"] += 1
        human["lockedQueue"] = None
        theo["lockedQueue"] = None
        human["shieldActive"] = False
        theo["shieldActive"] = False
    return replay


def submit_queue(state, actor, queue, banter=None):
    """Lock one mech's 3 commands. Resolves the round once both sides are in."""
    if actor not in ACTORS:
        raise MechError("actor must be human or theo")
    if state.get("phase") != "planning":
        raise MechError("match is not in the planning phase")
    mech = _mech_for(state, actor)
    if mech.get("lockedQueue"):
        raise MechError("queue already locked for this round")
    cleaned = validate_queue(queue, state.get("stepsPerRound", DEFAULT_STEPS))
    mech["lockedQueue"] = cleaned
    if banter:
        text = str(banter).strip()[:120]
        if actor == "theo":
            mech["trashTalk"] = text
        else:
            mech["banter"] = text
    if state["humanMech"]["lockedQueue"] and state["theoMech"]["lockedQueue"]:
        resolve_round(state)
    return state


def waiting_for_theo(state):
    return (
        state.get("phase") == "planning"
        and bool(state["humanMech"].get("lockedQueue"))
        and not state["theoMech"].get("lockedQueue")
    )


def _human_tendencies(state):
    counts = {command: 0 for command in COMMANDS}
    for entry in state.get("history", []):
        for command in entry.get("humanQueue") or []:
            if command in counts:
                counts[command] += 1
    total = sum(counts.values()) or 1
    return {
        "commandCounts": counts,
        "favoriteCommand": max(counts, key=counts.get) if any(counts.values()) else None,
        "fireRate": round(counts.get("FIRE_SHELL", 0) / total, 2),
        "roundsSeen": len(state.get("history", [])),
    }


def _firing_lines(state, actor):
    """Dry-run a shell in each cardinal direction from the mech's current tile."""
    mech = _mech_for(state, actor)
    saved_dir = mech["dir"]
    lines = {}
    try:
        for direction in DIRS:
            mech["dir"] = direction
            shell = _trace_shell(state, actor)
            target = shell["hit"] or ("crate" if shell["destroyedCrate"] else None)
            if not target:
                last = shell["points"][-1] if shell["points"] else [mech["x"], mech["y"]]
                tile = _tile_at(state["grid"], last[0], last[1])
                target = tile if tile != TILE_EMPTY else "empty"
            lines[direction] = {
                "target": target,
                "bounces": len(shell["bounces"]),
                "points": shell["points"],
            }
    finally:
        mech["dir"] = saved_dir
    return lines


def ascii_map(state):
    human = state["humanMech"]
    theo = state["theoMech"]
    rows = []
    for y in range(GRID_H):
        row = []
        for x in range(GRID_W):
            if human["x"] == x and human["y"] == y:
                row.append("H")
            elif theo["x"] == x and theo["y"] == y:
                row.append("T")
            else:
                tile = _tile_at(state["grid"], x, y)
                row.append({TILE_WALL: "#", TILE_CRATE: "C", TILE_MIRROR: "M", TILE_HAZARD: "!"}.get(tile, "."))
        rows.append("".join(row))
    legend = " ".join([
        f"H=you({human['dir']},{human['hp']}HP)",
        f"T=theo({theo['dir']},{theo['hp']}HP)",
        "#=wall", "C=crate", "M=mirror", "!=hazard", ".=floor",
    ])
    header = "   " + "".join(str(x) for x in range(GRID_W))
    return "\n".join([header] + [f"{y:2d} {row}" for y, row in enumerate(rows)] + [legend])


def inspect(state, viewer="theo"):
    """Tactical readout for the agent: map, geometry, and firing lines.

    The opposing mech's unrevealed queue stays hidden while planning.
    """
    human = state["humanMech"]
    theo = state["theoMech"]
    grid = state["grid"]
    tendencies = _human_tendencies(state)
    payload = {
        "ok": True,
        "matchId": state.get("matchId"),
        "roundNumber": state.get("roundNumber"),
        "phase": state.get("phase"),
        "winner": state.get("winner"),
        "waitingForTheo": waiting_for_theo(state),
        "stepsPerRound": normalize_steps(state.get("stepsPerRound", DEFAULT_STEPS)),
        "grid": {
            "width": grid["width"], "height": grid["height"],
            "walls": grid["walls"], "crates": grid["crates"], "hazards": grid["hazards"],
            "mirrors": grid["mirrors"], "pickups": grid.get("pickups", []),
        },
        "humanMech": {
            "x": human["x"], "y": human["y"], "dir": human["dir"], "hp": human["hp"],
            "shieldActive": human["shieldActive"],
            "locked": bool(human.get("lockedQueue")),
        },
        "theoMech": {
            "x": theo["x"], "y": theo["y"], "dir": theo["dir"], "hp": theo["hp"],
            "shieldActive": theo["shieldActive"],
            "locked": bool(theo.get("lockedQueue")),
        },
        "ascii": ascii_map(state),
        "firingLines": _firing_lines(state, "theo"),
        "humanTendencies": tendencies,
        "commands": list(COMMANDS),
        "history": state.get("history", [])[-6:],
    }
    if viewer == "theo":
        payload["humanMech"]["lockedQueue"] = (
            list(human["lockedQueue"]) if state.get("phase") != "planning" else None
        )
    else:
        payload["theoMech"]["lockedQueue"] = (
            list(theo["lockedQueue"]) if state.get("phase") != "planning" else None
        )
    return payload


def public_state(state, viewer="human"):
    """Match state for the phone client. Hidden queues stay hidden until resolve."""
    human = state["humanMech"]
    theo = state["theoMech"]
    planning = state.get("phase") == "planning"
    return {
        "ok": True,
        "matchId": state.get("matchId"),
        "roundNumber": state.get("roundNumber"),
        "phase": state.get("phase"),
        "winner": state.get("winner"),
        "waitingForTheo": waiting_for_theo(state),
        "grid": state["grid"],
        "humanMech": {
            "x": human["x"], "y": human["y"], "dir": human["dir"], "hp": human["hp"],
            "shieldActive": human["shieldActive"],
            "lockedQueue": list(human["lockedQueue"]) if human.get("lockedQueue") else None,
            "banter": human.get("banter") or "",
        },
        "theoMech": {
            "x": theo["x"], "y": theo["y"], "dir": theo["dir"], "hp": theo["hp"],
            "shieldActive": theo["shieldActive"],
            "lockedQueue": (None if planning else list(theo["lockedQueue"] or None)),
            "locked": bool(theo.get("lockedQueue")),
            "trashTalk": theo.get("trashTalk") or "",
        },
        "lastRoundReplay": state.get("lastRoundReplay"),
        "history": state.get("history", [])[-8:],
        "stats": state.get("stats", {"humanWins": 0, "theoWins": 0, "draws": 0}),
        "commands": list(COMMANDS),
        "stepsPerRound": normalize_steps(state.get("stepsPerRound", DEFAULT_STEPS)),
        "maxHp": MAX_HP,
    }


def _auto_plan(state, actor):
    """Fallback preference list; fitted to the match's steps-per-round below."""
    mech = _mech_for(state, actor)
    enemy = _mech_for(state, _other(actor))
    if enemy["hp"] <= 0:
        return ["RAISE_SHIELD", "RAISE_SHIELD", "RAISE_SHIELD"]
    enemy_actor = _other(actor)
    lines = _firing_lines(state, actor)
    hit_dirs = [d for d, line in lines.items() if line.get("target") == enemy_actor]
    if mech["dir"] in hit_dirs:
        return ["FIRE_SHELL", "RAISE_SHIELD", "FIRE_SHELL"]
    if hit_dirs:
        want = hit_dirs[0]
        if DIR_RIGHT[mech["dir"]] == want:
            return ["TURN_RIGHT", "FIRE_SHELL", "FIRE_SHELL"]
        if DIR_LEFT[mech["dir"]] == want:
            return ["TURN_LEFT", "FIRE_SHELL", "FIRE_SHELL"]
        return ["TURN_RIGHT", "TURN_RIGHT", "FIRE_SHELL"]
    # No clean line yet — close the distance and keep shooting; shells break
    # crates, so a probing shot often opens the lane for the next round.
    dx = enemy["x"] - mech["x"]
    dy = enemy["y"] - mech["y"]
    want = "E" if dx > 0 else "W" if dx < 0 else ("S" if dy > 0 else "N")
    if dy != 0 and abs(dy) >= abs(dx):
        want = "S" if dy > 0 else "N"
    if mech["dir"] == want:
        return ["MOVE_FORWARD", "FIRE_SHELL", "FIRE_SHELL"]
    if DIR_RIGHT[mech["dir"]] == want:
        return ["TURN_RIGHT", "FIRE_SHELL", "FIRE_SHELL"]
    if DIR_LEFT[mech["dir"]] == want:
        return ["TURN_LEFT", "FIRE_SHELL", "FIRE_SHELL"]
    return ["TURN_RIGHT", "TURN_RIGHT", "FIRE_SHELL"]


def auto_queue(state, actor="theo"):
    """Deterministic fallback queue so a match never stalls on an idle opponent."""
    steps = normalize_steps(state.get("stepsPerRound", DEFAULT_STEPS))
    plan = _auto_plan(state, actor)
    filler = ["FIRE_SHELL", "RAISE_SHIELD", "MOVE_FORWARD", "FIRE_SHELL"]
    fitted = list(plan[:steps])
    while len(fitted) < steps:
        fitted.append(filler[len(fitted) % len(filler)])
    return validate_queue(fitted, steps)
