package src.OTDR.model;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/** Ordered collection of {@link OtdrEvent}s. Contains no UI code. */
public class OtdrEvents {
    private final List<OtdrEvent> events = new ArrayList<OtdrEvent>();

    public OtdrEvent add(float location, EventType type) {
        OtdrEvent event = new OtdrEvent(location, type);
        events.add(event);
        return event;
    }

    public boolean remove(OtdrEvent event) {
        return events.remove(event);
    }

    public void clear() {
        events.clear();
    }

    public int size() {
        return events.size();
    }

    public OtdrEvent get(int index) {
        return events.get(index);
    }

    public List<OtdrEvent> getAll() {
        return Collections.unmodifiableList(events);
    }
}
