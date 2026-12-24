package src.OTDR.model;

import java.util.Objects;

/**
 * A known correspondence between a KMZ placemark and a fiber location: the OTDR reading (km of fiber)
 * at the place where the placemark is on the route.
 */
public final class Anchor {
    private final KmzPoint point;
    private final double fiberKm;

    public Anchor(KmzPoint point, double fiberKm) {
        this.point = Objects.requireNonNull(point, "point");
        this.fiberKm = fiberKm;
    }

    public KmzPoint getPoint() {
        return point;
    }

    public double getFiberKm() {
        return fiberKm;
    }
}
