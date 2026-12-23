package src.OTDR.model;

import java.util.Objects;

/** A single OTDR event: a location along the fiber and its type. */
public final class OtdrEvent {
    private final float location;
    private final EventType type;

    public OtdrEvent(float location, EventType type) {
        this.location = location;
        this.type = Objects.requireNonNull(type, "type");
    }

    public float getLocation() {
        return location;
    }

    public EventType getType() {
        return type;
    }

    @Override
    public String toString() {
        return "OtdrEvent[location=" + location + ", type=" + type + "]";
    }
}
