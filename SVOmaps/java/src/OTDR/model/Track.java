package src.OTDR.model;

import net.sf.geographiclib.Geodesic;
import net.sf.geographiclib.GeodesicData;

import java.util.List;

/**
 * A route made of one or more parts, with cumulative distances (meters) computed on the
 * WGS84 ellipsoid with GeographicLib. The jump between the end of one part and the start of
 * the next is not counted (separate LineStrings are separate recordings).
 */
public final class Track {
    private final double[] lon;
    private final double[] lat;
    private final double[] alt;
    private final double[] cumulative;
    private final boolean[] partStart;

    private Track(double[] lon, double[] lat, double[] alt, double[] cumulative, boolean[] partStart) {
        this.lon = lon;
        this.lat = lat;
        this.alt = alt;
        this.cumulative = cumulative;
        this.partStart = partStart;
    }

    /** @param parts each part is a list of {lon, lat, alt} vertices; parts with fewer than 2 vertices are ignored */
    public static Track fromParts(List<List<double[]>> parts) {
        int n = 0;
        for (List<double[]> part : parts) {
            if (part.size() > 1) {
                n += part.size();
            }
        }
        double[] lon = new double[n];
        double[] lat = new double[n];
        double[] alt = new double[n];
        boolean[] partStart = new boolean[n];
        int i = 0;
        for (List<double[]> part : parts) {
            if (part.size() < 2) {
                continue;
            }
            if (i > 0) {
                partStart[i] = true;
            }
            for (double[] c : part) {
                lon[i] = c[0];
                lat[i] = c[1];
                alt[i] = c[2];
                i++;
            }
        }
        double[] cumulative = new double[n];
        for (int k = 1; k < n; k++) {
            cumulative[k] = partStart[k]
                    ? cumulative[k - 1]
                    : cumulative[k - 1] + Geodesic.WGS84.Inverse(lat[k - 1], lon[k - 1], lat[k], lon[k]).s12;
        }
        return new Track(lon, lat, alt, cumulative, partStart);
    }

    public boolean isEmpty() {
        return lon.length < 2;
    }

    /** Total route length in meters. */
    public double length() {
        return lon.length == 0 ? 0 : cumulative[lon.length - 1];
    }

    /**
     * Finds where a point lies along the route: the closest position on the route, in meters from the start.
     * If the route passes near the same spot twice, the match not behind {@code minAlong} is preferred
     * (within 30 m of the closest one), so successive anchors stay in route order.
     *
     * @return {distance along the route in meters, distance of the point from the route in meters}
     */
    public double[] locate(double pointLon, double pointLat, double minAlong) {
        double[] best = null;
        double[] bestForward = null;
        for (int i = 0; i < lon.length - 1; i++) {
            if (partStart[i + 1]) {
                continue;
            }
            double segment = cumulative[i + 1] - cumulative[i];
            GeodesicData ab = Geodesic.WGS84.Inverse(lat[i], lon[i], lat[i + 1], lon[i + 1]);
            GeodesicData ap = Geodesic.WGS84.Inverse(lat[i], lon[i], pointLat, pointLon);
            double x = 0; // distance of the point's projection from vertex i, along the segment
            if (ap.s12 > 0 && segment > 0) {
                x = ap.s12 * Math.cos(Math.toRadians(ap.azi1 - ab.azi1));
                x = Math.max(0, Math.min(segment, x));
            }
            GeodesicData q = Geodesic.WGS84.InverseLine(lat[i], lon[i], lat[i + 1], lon[i + 1]).Position(x);
            double offset = Geodesic.WGS84.Inverse(q.lat2, q.lon2, pointLat, pointLon).s12;
            double along = cumulative[i] + x;
            if (best == null || offset < best[1]) {
                best = new double[] {along, offset};
            }
            if (along >= minAlong && (bestForward == null || offset < bestForward[1])) {
                bestForward = new double[] {along, offset};
            }
        }
        if (best == null) {
            return new double[] {0, Double.NaN};
        }
        return bestForward != null && bestForward[1] <= best[1] + 30 ? bestForward : best;
    }

    /**
     * Position at a distance (meters) from the start: the point is found on the geodesic between
     * the two neighbouring vertices. Altitude is interpolated linearly.
     *
     * @return {lon, lat, alt}, or null if the distance is outside the route
     */
    public double[] pointAtDistance(double along) {
        int n = lon.length;
        if (n < 2 || !(along >= 0) || along > length()) {
            return null;
        }
        for (int i = 0; i < n - 1; i++) {
            if (partStart[i + 1] || along > cumulative[i + 1]) {
                continue;
            }
            double segment = cumulative[i + 1] - cumulative[i];
            double d = Math.max(0, Math.min(segment, along - cumulative[i]));
            double t = segment > 0 ? d / segment : 0;
            GeodesicData p = Geodesic.WGS84
                    .InverseLine(lat[i], lon[i], lat[i + 1], lon[i + 1])
                    .Position(d);
            return new double[] {p.lon2, p.lat2, alt[i] + t * (alt[i + 1] - alt[i])};
        }
        return new double[] {lon[n - 1], lat[n - 1], alt[n - 1]};
    }
}
