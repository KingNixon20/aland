"""Server-authoritative chess rules for the aChess phone app.

The ALand server intentionally avoids a third-party chess dependency so it keeps
running on a bare Termux install. This module implements the complete FEN
subset needed by a normal game: legal move generation, castling, en passant,
promotion, check, checkmate, stalemate, and common draw rules.

The database and HTTP wrappers live in server.py; this module only understands
positions and moves, which keeps it easy to test in isolation.
"""
from __future__ import annotations

import copy
import re

STARTING_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"

PIECE_NAMES = {
    "p": "pawn", "n": "knight", "b": "bishop", "r": "rook",
    "q": "queen", "k": "king",
}
UNICODE = {
    "P": "♙", "N": "♘", "B": "♗", "R": "♖", "Q": "♕", "K": "♔",
    "p": "♟", "n": "♞", "b": "♝", "r": "♜", "q": "♛", "k": "♚",
}
PROMOTION_PIECES = "qrbn"
FILES = "abcdefgh"
KNIGHT_STEPS = ((-2, -1), (-2, 1), (-1, -2), (-1, 2), (1, -2), (1, 2), (2, -1), (2, 1))
KING_STEPS = ((-1, -1), (-1, 0), (-1, 1), (0, -1), (0, 1), (1, -1), (1, 0), (1, 1))
BISHOP_DIRS = ((-1, -1), (-1, 1), (1, -1), (1, 1))
ROOK_DIRS = ((-1, 0), (1, 0), (0, -1), (0, 1))


class ChessError(ValueError):
    """Raised when a FEN or move cannot be understood."""


def square_name(index):
    if index is None or index < 0 or index > 63:
        return None
    return FILES[index % 8] + str(8 - index // 8)


def square_index(name):
    value = str(name or "").strip().lower()
    if not re.match(r"^[a-h][1-8]$", value):
        raise ChessError(f"invalid square: {name}")
    return (8 - int(value[1])) * 8 + (ord(value[0]) - ord("a"))


def _color(piece):
    if not piece:
        return None
    return "WHITE" if piece.isupper() else "BLACK"


def _is_white(piece):
    return bool(piece and piece.isupper())


def _is_black(piece):
    return bool(piece and piece.islower())


def _own(piece, white):
    return _is_white(piece) if white else _is_black(piece)


def _enemy(piece, white):
    return _is_black(piece) if white else _is_white(piece)


def _offset(index, dr, dc):
    row = index // 8 + dr
    col = index % 8 + dc
    if row < 0 or row > 7 or col < 0 or col > 7:
        return None
    return row * 8 + col


class ChessGame:
    """A mutable chess position with full legal-move validation."""

    def __init__(self, board, turn="w", castling="KQkq", ep=None,
                 halfmove=0, fullmove=1, history=None, position_counts=None):
        self.board = board
        self.turn = "w" if turn == "w" else "b"
        self.castling = "".join(ch for ch in "KQkq" if ch in (castling or ""))
        self.ep = ep
        self.halfmove = max(0, int(halfmove or 0))
        self.fullmove = max(1, int(fullmove or 1))
        self.history = list(history or [])
        self.position_counts = dict(position_counts or {})
        if not self.position_counts:
            self.position_counts[self._position_key()] = 1

    @classmethod
    def standard(cls):
        return cls.from_fen(STARTING_FEN)

    @classmethod
    def from_fen(cls, fen):
        parts = str(fen or "").strip().split()
        if len(parts) < 4:
            raise ChessError("FEN needs at least four fields")
        rows = parts[0].split("/")
        if len(rows) != 8:
            raise ChessError("FEN board must have eight ranks")
        board = []
        for row in rows:
            for character in row:
                if character.isdigit():
                    board.extend([None] * int(character))
                elif character in "pnbrqkPNBRQK":
                    board.append(character)
                else:
                    raise ChessError(f"invalid FEN piece: {character}")
        if len(board) != 64:
            raise ChessError("FEN board must describe 64 squares")
        turn = parts[1] if parts[1] in ("w", "b") else "w"
        castling = parts[2] if parts[2] != "-" else ""
        ep = None if parts[3] == "-" else square_index(parts[3])
        halfmove = int(parts[4]) if len(parts) > 4 and parts[4].isdigit() else 0
        fullmove = int(parts[5]) if len(parts) > 5 and parts[5].isdigit() else 1
        return cls(board, turn, castling, ep, halfmove, fullmove)

    @classmethod
    def from_history(cls, history):
        """Replays a stored move list so captured pieces and repetition work."""
        game = cls.standard()
        for entry in history or []:
            move = entry.get("uci") if isinstance(entry, dict) else entry
            if not move:
                continue
            game.push(move)
            if isinstance(entry, dict):
                if entry.get("san"):
                    game.history[-1]["san"] = str(entry["san"])
                if entry.get("at"):
                    game.history[-1]["at"] = str(entry["at"])
                if entry.get("by"):
                    game.history[-1]["by"] = str(entry["by"])
        return game

    def copy(self):
        return ChessGame(
            copy.copy(self.board), self.turn, self.castling, self.ep,
            self.halfmove, self.fullmove,
            [dict(entry) for entry in self.history],
            dict(self.position_counts),
        )

    def to_fen(self):
        rows = []
        for row in range(8):
            value = ""
            empty = 0
            for col in range(8):
                piece = self.board[row * 8 + col]
                if piece:
                    if empty:
                        value += str(empty)
                        empty = 0
                    value += piece
                else:
                    empty += 1
            if empty:
                value += str(empty)
            rows.append(value)
        ep = square_name(self.ep) if self.ep is not None else "-"
        return " ".join([
            "/".join(rows), self.turn, self.castling or "-", ep,
            str(self.halfmove), str(self.fullmove),
        ])

    def _position_key(self):
        ep_key = "-"
        if self.ep is not None and self._ep_capture_available(self.ep):
            ep_key = square_name(self.ep)
        return f"{self._board_fen()} {self.turn} {self.castling or '-'} {ep_key}"

    def _board_fen(self):
        return self.to_fen().split()[0]

    @property
    def white_to_move(self):
        return self.turn == "w"

    def piece_at(self, square):
        return self.board[square_index(square)]

    def king_square(self, white):
        target = "K" if white else "k"
        for index, piece in enumerate(self.board):
            if piece == target:
                return index
        return None

    def in_check(self, white=None):
        if white is None:
            white = self.white_to_move
        king = self.king_square(white)
        return king is not None and self._attacked(king, not white)

    def _attacked(self, square, by_white):
        row = square // 8
        col = square % 8
        pawn = "P" if by_white else "p"
        pawn_row = row + 1 if by_white else row - 1
        for delta in (-1, 1):
            source_row = pawn_row
            source_col = col + delta
            if 0 <= source_row < 8 and 0 <= source_col < 8:
                if self.board[source_row * 8 + source_col] == pawn:
                    return True
        knight = "N" if by_white else "n"
        for dr, dc in KNIGHT_STEPS:
            r, c = row + dr, col + dc
            if 0 <= r < 8 and 0 <= c < 8 and self.board[r * 8 + c] == knight:
                return True
        king = "K" if by_white else "k"
        for dr, dc in KING_STEPS:
            r, c = row + dr, col + dc
            if 0 <= r < 8 and 0 <= c < 8 and self.board[r * 8 + c] == king:
                return True
        for directions, pieces in ((ROOK_DIRS, ("R", "r", "Q", "q")), (BISHOP_DIRS, ("B", "b", "Q", "q"))):
            for dr, dc in directions:
                r, c = row + dr, col + dc
                while 0 <= r < 8 and 0 <= c < 8:
                    piece = self.board[r * 8 + c]
                    if piece:
                        if piece in pieces and _is_white(piece) == by_white:
                            return True
                        break
                    r += dr
                    c += dc
        return False

    def _ep_capture_available(self, target):
        if target is None or self.ep is None:
            return False
        for move in self._pseudo_moves(self.white_to_move):
            if move["to"] == target and move.get("ep"):
                return True
        return False

    def _add_move(self, moves, start, end, piece, promotion=None, extra=None):
        move = {
            "from": start, "to": end, "piece": piece,
            "captured": self.board[end], "promotion": promotion,
        }
        if extra:
            move.update(extra)
        moves.append(move)


    def _pseudo_moves(self, white):
        moves = []
        for index, piece in enumerate(self.board):
            if not _own(piece, white):
                continue
            row, col = index // 8, index % 8
            kind = piece.lower()
            if kind == "p":
                direction = -1 if white else 1
                start_row = 6 if white else 1
                last_row = 0 if white else 7
                one_row = row + direction
                if 0 <= one_row < 8:
                    one = one_row * 8 + col
                    if self.board[one] is None:
                        if one_row == last_row:
                            for promotion in PROMOTION_PIECES:
                                self._add_move(moves, index, one, piece, promotion)
                        else:
                            self._add_move(moves, index, one, piece)
                            two_row = row + direction * 2
                            if row == start_row and 0 <= two_row < 8:
                                two = two_row * 8 + col
                                if self.board[two] is None:
                                    self._add_move(moves, index, two, piece, extra={"double": True})
                    for dc in (-1, 1):
                        c = col + dc
                        if 0 <= c < 8:
                            target = one_row * 8 + c
                            victim = self.board[target]
                            if _enemy(victim, white):
                                if one_row == last_row:
                                    for promotion in PROMOTION_PIECES:
                                        self._add_move(moves, index, target, piece, promotion)
                                else:
                                    self._add_move(moves, index, target, piece)
                            elif self.ep is not None and target == self.ep:
                                self._add_move(moves, index, target, piece, extra={"ep": True})
            elif kind == "n":
                for dr, dc in KNIGHT_STEPS:
                    target = _offset(index, dr, dc)
                    if target is None:
                        continue
                    victim = self.board[target]
                    if victim is None or _enemy(victim, white):
                        self._add_move(moves, index, target, piece)
            elif kind in ("b", "r", "q"):
                directions = (BISHOP_DIRS if kind == "b" else ROOK_DIRS if kind == "r"
                              else BISHOP_DIRS + ROOK_DIRS)
                for dr, dc in directions:
                    r, c = row + dr, col + dc
                    while 0 <= r < 8 and 0 <= c < 8:
                        target = r * 8 + c
                        victim = self.board[target]
                        if victim is None:
                            self._add_move(moves, index, target, piece)
                        else:
                            if _enemy(victim, white):
                                self._add_move(moves, index, target, piece)
                            break
                        r += dr
                        c += dc
            elif kind == "k":
                for dr, dc in KING_STEPS:
                    target = _offset(index, dr, dc)
                    if target is None:
                        continue
                    victim = self.board[target]
                    if victim is None or _enemy(victim, white):
                        self._add_move(moves, index, target, piece)
                home = 60 if white else 4
                if index == home and not self._attacked(home, not white):
                    rights = "KQ" if white else "kq"
                    rook = "R" if white else "r"
                    if rights[0] in self.castling:
                        corner = 63 if white else 7
                        if self.board[corner] == rook and all(self.board[home + step] is None for step in (1, 2)):
                            if not self._attacked(home + 1, not white) and not self._attacked(home + 2, not white):
                                self._add_move(moves, index, home + 2, piece, extra={"castle": "K"})
                    if rights[1] in self.castling:
                        corner = 56 if white else 0
                        if self.board[corner] == rook and all(self.board[home - step] is None for step in (1, 2, 3)):
                            if not self._attacked(home - 1, not white) and not self._attacked(home - 2, not white):
                                self._add_move(moves, index, home - 2, piece, extra={"castle": "Q"})
        return moves

    def _apply_to_board(self, board, move):
        start, end, piece = move["from"], move["to"], move["piece"]
        board[start] = None
        if move.get("ep"):
            captured_index = end + (8 if _is_white(piece) else -8)
            move["captured"] = board[captured_index]
            board[captured_index] = None
        board[end] = (move["promotion"].upper() if _is_white(piece) else move["promotion"].lower()) \
            if move.get("promotion") else piece
        if move.get("castle") == "K":
            rook_from = 63 if _is_white(piece) else 7
            rook_to = 61 if _is_white(piece) else 5
            board[rook_to], board[rook_from] = board[rook_from], None
        elif move.get("castle") == "Q":
            rook_from = 56 if _is_white(piece) else 0
            rook_to = 59 if _is_white(piece) else 3
            board[rook_to], board[rook_from] = board[rook_from], None
        return board


    def _legal_moves_raw(self):
        white = self.white_to_move
        legal = []
        for move in self._pseudo_moves(white):
            trial = copy.copy(self.board)
            self._apply_to_board(trial, dict(move))
            king = None
            target = "K" if white else "k"
            for index, piece in enumerate(trial):
                if piece == target:
                    king = index
                    break
            if king is None:
                continue
            saved = self.board
            self.board = trial
            try:
                attacked = self._attacked(king, not white)
            finally:
                self.board = saved
            if not attacked:
                legal.append(move)
        return legal

    def _san_candidates(self, move):
        piece = move["piece"]
        if piece.lower() == "p":
            return ""
        same = [other for other in self._legal_moves_raw()
                if other["to"] == move["to"] and other["piece"] == piece
                and other["from"] != move["from"]]
        if not same:
            return ""
        start_file = square_name(move["from"])[0]
        start_rank = square_name(move["from"])[1]
        if all(square_name(other["from"])[0] != start_file for other in same):
            return start_file
        if all(square_name(other["from"])[1] != start_rank for other in same):
            return start_rank
        return square_name(move["from"])

    def san_for(self, move):
        piece = move["piece"]
        end = square_name(move["to"])
        if move.get("castle") == "K":
            text = "O-O"
        elif move.get("castle") == "Q":
            text = "O-O-O"
        elif piece.lower() == "p":
            text = (square_name(move["from"])[0] if move.get("captured") or move.get("ep") else "") + \
                ("x" if move.get("captured") or move.get("ep") else "") + end
            if move.get("promotion"):
                text += "=" + move["promotion"].upper()
        else:
            text = piece.upper() + self._san_candidates(move) + \
                ("x" if move.get("captured") else "") + end
        trial = self.copy()
        trial._apply_move(move)
        if trial.in_check():
            legal = trial._legal_moves_raw()
            text += "#" if not legal else "+"
        return text

    def legal_moves(self):
        result = []
        for move in self._legal_moves_raw():
            uci = square_name(move["from"]) + square_name(move["to"]) + (move.get("promotion") or "")
            result.append({
                "uci": uci,
                "san": self.san_for(move),
                "from": square_name(move["from"]),
                "to": square_name(move["to"]),
                "piece": move["piece"],
                "promotion": (move.get("promotion") or "").lower() or None,
                "capture": bool(move.get("captured") or move.get("ep")),
                "_move": move,
            })
        return result

    def find_move(self, text):
        value = str(text or "").strip()
        if not value:
            raise ChessError("move is required")
        compact = re.sub(r"\s+", "", value)
        compact = re.sub(r"^[0-9]+\.+", "", compact)
        uci_match = re.match(r"^([a-h][1-8])[-x]?([a-h][1-8])([qrbnQRBN])?$", compact)
        moves = self.legal_moves()
        if uci_match:
            start, end, promotion = uci_match.groups()
            wanted = (start + end + (promotion or "")).lower()
            candidates = [move for move in moves if move["uci"].lower() == wanted]
            if not candidates and promotion is None:
                candidates = [move for move in moves if move["uci"].lower() == start + end]
            if candidates:
                return candidates[0]
            raise ChessError(f"illegal move: {value}")
        normalized = compact.replace("0-0-0", "O-O-O").replace("0-0", "O-O")
        normalized = normalized.replace("x", "").replace("=", "").replace("+", "").replace("#", "").replace("!", "").replace("?", "")
        for move in moves:
            san = move["san"].replace("x", "").replace("=", "").replace("+", "").replace("#", "").replace("!", "").replace("?", "")
            if san.lower() == normalized.lower():
                return move
        raise ChessError(f"illegal move: {value}. Legal moves: " + ", ".join(move["uci"] for move in moves[:20]))


    def _apply_move(self, move):
        piece = move["piece"]
        white = _is_white(piece)
        start, end = move["from"], move["to"]
        self.board = self._apply_to_board(self.board, move)
        rights = set(self.castling)
        if piece.lower() == "k":
            rights.discard("K" if white else "k")
            rights.discard("Q" if white else "q")
        if start == 63 or end == 63:
            rights.discard("K")
        if start == 56 or end == 56:
            rights.discard("Q")
        if start == 7 or end == 7:
            rights.discard("k")
        if start == 0 or end == 0:
            rights.discard("q")
        self.castling = "".join(ch for ch in "KQkq" if ch in rights)
        self.ep = None
        if piece.lower() == "p" and move.get("double"):
            self.ep = end + (8 if white else -8)
        if piece.lower() == "p" or move.get("captured") or move.get("ep"):
            self.halfmove = 0
        else:
            self.halfmove += 1
        if not white:
            self.fullmove += 1
        self.turn = "b" if self.turn == "w" else "w"
        key = self._position_key()
        self.position_counts[key] = self.position_counts.get(key, 0) + 1
        return move

    def push(self, move_text, record=True):
        move = self.find_move(move_text)
        san = move["san"]
        actual = move["_move"]
        by = "WHITE" if _is_white(actual["piece"]) else "BLACK"
        self._apply_move(actual)
        if record:
            self.history.append({
                "uci": move["uci"], "san": san, "by": by,
                "captured": actual.get("captured"),
            })
        return {"uci": move["uci"], "san": san, "by": by, "captured": actual.get("captured")}

    def result(self):
        """Returns (status, winner_color) with winner_color in w/b/None."""
        if not self._legal_moves_raw():
            if self.in_check():
                return "CHECKMATE", ("b" if self.white_to_move else "w")
            return "STALEMATE", None
        if self.halfmove >= 100:
            return "DRAW", None
        if self._insufficient_material():
            return "DRAW", None
        if self.position_counts.get(self._position_key(), 0) >= 3:
            return "DRAW", None
        return "ACTIVE", None

    def _insufficient_material(self):
        pieces = [piece for piece in self.board if piece]
        if any(piece.lower() in ("p", "r", "q") for piece in pieces):
            return False
        bishop_squares = [i % 2 for i, piece in enumerate(self.board)
                          if piece and piece.lower() == "b"]
        knights = [piece for piece in pieces if piece.lower() == "n"]
        if len(pieces) <= 2:
            return True
        if len(knights) == 1 and len(pieces) == 3:
            return True
        if knights:
            return False
        if bishop_squares and len(set(bishop_squares)) == 1 and len(pieces) == len(bishop_squares) + 2:
            return True
        return False

    def captured_pieces(self):
        lost = {"WHITE": [], "BLACK": []}
        for entry in self.history:
            piece = entry.get("captured")
            if piece:
                lost[_color(piece)].append(piece)
        return lost

    def last_move(self):
        if not self.history:
            return None
        entry = self.history[-1]
        uci = str(entry.get("uci") or "")
        if len(uci) >= 4:
            return {"from": uci[:2], "to": uci[2:4]}
        return None

    def squares(self):
        values = {}
        for index, piece in enumerate(self.board):
            if not piece:
                continue
            values[square_name(index)] = {
                "piece": piece,
                "unicode": UNICODE.get(piece, ""),
                "type": PIECE_NAMES.get(piece.lower(), "piece"),
                "color": _color(piece),
            }
        return values

    def visual_rows(self):
        rows = []
        for row in range(8):
            cells = []
            for col in range(8):
                piece = self.board[row * 8 + col]
                cells.append(UNICODE.get(piece, ".") if piece else ".")
            rows.append(f"{8 - row} " + " ".join(cells))
        rows.append("  " + " ".join(FILES))
        return rows


def game_view(game, game_id, user_color, created_at=None, updated_at=None,
              stored_status=None, stored_winner=None):
    """Serializes a game for the phone UI and MCP tools."""
    status, winner_color = game.result()
    user_color = "BLACK" if str(user_color).upper() == "BLACK" else "WHITE"
    user_is_white = user_color == "WHITE"
    turn = "USER" if game.white_to_move == user_is_white else "AGENT"
    winner = None
    if winner_color:
        winner = "USER" if (winner_color == "w") == user_is_white else "AGENT"
    # Resignations cannot be derived from the position, so honor the stored result.
    if stored_status and stored_status != "ACTIVE" and status == "ACTIVE":
        status = stored_status
        winner = stored_winner if stored_winner in ("USER", "AGENT") else None
    lost = game.captured_pieces()
    captured_by_user = lost["BLACK"] if user_is_white else lost["WHITE"]
    captured_by_agent = lost["WHITE"] if user_is_white else lost["BLACK"]
    check = game.in_check()
    check_square = square_name(game.king_square(game.white_to_move)) if check else None
    legal = game.legal_moves()
    for move in legal:
        move.pop("_move", None)
    by_from = {}
    for move in legal:
        by_from.setdefault(move["from"], []).append({
            "uci": move["uci"], "to": move["to"],
            "promotion": move["promotion"], "san": move["san"], "capture": move["capture"],
        })
    history = []
    for entry in game.history:
        history.append({
            "san": entry.get("san", ""),
            "uci": entry.get("uci", ""),
            "by": "USER" if str(entry.get("by", "")).upper() == user_color else "AGENT",
        })
    return {
        "id": game_id,
        "fen": game.to_fen(),
        "userColor": user_color,
        "turn": turn,
        "status": status,
        "winner": winner,
        "check": check,
        "checkSquare": check_square,
        "lastMove": game.last_move(),
        "squares": game.squares(),
        "legalMoves": legal,
        "legalMovesByFrom": by_from,
        "capturedByUser": captured_by_user,
        "capturedByAgent": captured_by_agent,
        "history": history,
        "visual": game.visual_rows(),
        "createdAt": created_at,
        "updatedAt": updated_at,
    }

