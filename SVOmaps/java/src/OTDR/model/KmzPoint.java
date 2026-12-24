package src.OTDR.model;

import java.util.Locale;

/**
 * A point placemark of a KMZ; it can be chosen as an anchor.
 * It may carry its position along the route (distance from the route start), how far it is from the
 * route, and, if the KMZ was already processed, the OTDR distance it was anchored at.
 */
public final class KmzPoint {
    private final String name;
    private final double lon;
    private final double lat;
    private final int index;
    private final double routeKm;
    private final double offsetM;
    private final double anchorFiberKm;

    /** @param index position of the point among the point placemarks of the KMZ, in document order */
    public KmzPoint(String name, double lon, double lat, int index) {
        this(name, lon, lat, index, Double.NaN, Double.NaN, Double.NaN);
    }

    private KmzPoint(String name, double lon, double lat, int index,
                     double routeKm, double offsetM, double anchorFiberKm) {
        this.name = name == null || name.trim().isEmpty() ? "(unnamed)" : name.trim();
        this.lon = lon;
        this.lat = lat;
        this.index = index;
        this.routeKm = routeKm;
        this.offsetM = offsetM;
        this.anchorFiberKm = anchorFiberKm;
    }

    /** Copy with the distance along the route (km, from the route start) and the distance from the route (m). */
    public KmzPoint withRoutePosition(double routeKm, double offsetM) {
        return new KmzPoint(name, lon, lat, index, routeKm, offsetM, anchorFiberKm);
    }

    /** Copy marked as an existing anchor at this OTDR distance (km of fiber). */
    public KmzPoint withAnchorFiberKm(double fiberKm) {
        return new KmzPoint(name, lon, lat, index, routeKm, offsetM, fiberKm);
    }

    public String getName() {
        return name;
    }

    public double getLon() {
        return lon;
    }

    public double getLat() {
        return lat;
    }

    /** Position among the point placemarks of the KMZ, in document order. */
    public int getIndex() {
        return index;
    }

    /** Distance from the route start in km, or NaN if unknown. */
    public double getRouteKm() {
        return routeKm;
    }

    /** Distance of the placemark from the route in meters, or NaN if unknown. */
    public double getOffsetM() {
        return offsetM;
    }

    /** True if the KMZ already marks this placemark as an anchor (from a previous run). */
    public boolean isAnchor() {
        return !Double.isNaN(anchorFiberKm);
    }

    /** OTDR distance (km of fiber) this placemark was anchored at, or NaN if it is not an anchor. */
    public double getAnchorFiberKm() {
        return anchorFiberKm;
    }

    @Override
    public String toString() {
        return Double.isNaN(routeKm)
                ? name
                : String.format(Locale.ROOT, "%s @ %.3f km", name, routeKm);
    }
}
