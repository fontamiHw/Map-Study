package src.OTDR.model;

import java.util.Locale;

/**
 * A point placemark of a KMZ; it can be chosen as an anchor.
 * It may carry its position along the route (distance from the route start) and how far it is from the route.
 */
public final class KmzPoint {
    private final String name;
    private final double lon;
    private final double lat;
    private final double routeKm;
    private final double offsetM;

    public KmzPoint(String name, double lon, double lat) {
        this(name, lon, lat, Double.NaN, Double.NaN);
    }

    private KmzPoint(String name, double lon, double lat, double routeKm, double offsetM) {
        this.name = name == null || name.trim().isEmpty() ? "(unnamed)" : name.trim();
        this.lon = lon;
        this.lat = lat;
        this.routeKm = routeKm;
        this.offsetM = offsetM;
    }

    /** Copy with the distance along the route (km, from the route start) and the distance from the route (m). */
    public KmzPoint withRoutePosition(double routeKm, double offsetM) {
        return new KmzPoint(name, lon, lat, routeKm, offsetM);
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

    /** Distance from the route start in km, or NaN if unknown. */
    public double getRouteKm() {
        return routeKm;
    }

    /** Distance of the placemark from the route in meters, or NaN if unknown. */
    public double getOffsetM() {
        return offsetM;
    }

    @Override
    public String toString() {
        return Double.isNaN(routeKm)
                ? name
                : String.format(Locale.ROOT, "%s @ %.3f km", name, routeKm);
    }
}
