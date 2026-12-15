package com.aland.app;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;

/** In-memory ring buffer of server log lines. Caps memory on long runs. */
public final class LogBuffer {
    private final int capacity;
    private final ArrayDeque<String> lines = new ArrayDeque<>();
    private long seq;

    public LogBuffer(int capacity) {
        this.capacity = Math.max(50, capacity);
    }

    public synchronized void append(String line) {
        if (line == null) {
            return;
        }
        String text = line;
        // Keep long code/dump lines readable in the panel instead of clipping them.
        if (text.length() > 8000) {
            text = text.substring(0, 8000) + "…";
        }
        lines.addLast(text);
        while (lines.size() > capacity) {
            lines.removeFirst();
        }
        seq++;
    }

    public synchronized List<String> snapshot() {
        return new ArrayList<>(lines);
    }

    public synchronized long seq() {
        return seq;
    }

    public synchronized void clear() {
        lines.clear();
    }
}
