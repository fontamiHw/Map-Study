package src.OTDR.model;

/** Type of an OTDR event. */
public enum EventType {
    LOSS("loss"),
    REFLECTION("reflection"),
    BOTH("both"),
    FIBER_END("fiberEnd");

    private final String label;

    EventType(String label) {
        this.label = label;
    }

    @Override
    public String toString() {
        return label;
    }
}
