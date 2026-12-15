package com.aland.app;

/** One row in the "Agents in the world" list. */
public final class AgentSnapshot {
    public final String id;
    public final String name;
    public final String role;
    public final String state;
    public final String stateLabel;
    public final String lastActiveAt;
    public final String nextBeatAt;
    public final String lastAction;
    public final String location;
    public final boolean isResident;

    public AgentSnapshot(
            String id,
            String name,
            String role,
            String state,
            String stateLabel,
            String lastActiveAt,
            String nextBeatAt,
            String lastAction,
            String location,
            boolean isResident) {
        this.id = id == null ? "" : id;
        this.name = name == null || name.isEmpty() ? this.id : name;
        this.role = role == null ? "" : role;
        this.state = state == null ? "" : state;
        this.stateLabel = stateLabel == null || stateLabel.isEmpty() ? this.state : stateLabel;
        this.lastActiveAt = lastActiveAt == null ? "" : lastActiveAt;
        this.nextBeatAt = nextBeatAt == null ? "" : nextBeatAt;
        this.lastAction = lastAction == null ? "" : lastAction;
        this.location = location == null ? "" : location;
        this.isResident = isResident;
    }
}
