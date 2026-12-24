package src.OTDR.model;

import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.TreeMap;

/**
 * Piecewise-linear mapping from fiber km (what the OTDR measures) to route km (distance along the KMZ route).
 *
 * <p>It is defined by knots (fiberKm, routeKm). Between two knots the mapping is linear, so the
 * fiber/route ratio is calibrated locally and errors cannot build up along the path.
 */
public final class FiberRouteMap {
    private static final double EPS_KM = 1e-6;

    private final double[] fiber;
    private final double[] route;
    private final boolean extrapolate;

    private FiberRouteMap(double[] fiber, double[] route, boolean extrapolate) {
        this.fiber = fiber;
        this.route = route;
        this.extrapolate = extrapolate;
    }

    /**
     * Route km for a fiber km, or NaN if it is before the start, or past the last knot when
     * extrapolation is off (i.e. past the fiber end).
     */
    public double toRoute(double fiberKm) {
        int n = fiber.length;
        if (fiberKm < fiber[0] - EPS_KM) {
            return Double.NaN;
        }
        if (fiberKm > fiber[n - 1] + EPS_KM && !extrapolate) {
            return Double.NaN;
        }
        int i = segmentIndex(fiberKm);
        if (i < 0) { // single knot: route km equals fiber km
            return route[0] + (fiberKm - fiber[0]);
        }
        return route[i] + (fiberKm - fiber[i]) * slope(i);
    }

    /** Route km per fiber km in the segment containing this fiber location. */
    public double scaleAt(double fiberKm) {
        int i = segmentIndex(fiberKm);
        return i < 0 ? 1.0 : slope(i);
    }

    private int segmentIndex(double fiberKm) {
        int n = fiber.length;
        if (n < 2) {
            return -1;
        }
        for (int i = 0; i < n - 2; i++) {
            if (fiberKm <= fiber[i + 1]) {
                return i;
            }
        }
        return n - 2; // last segment (also used to extrapolate)
    }

    private double slope(int i) {
        return (route[i + 1] - route[i]) / (fiber[i + 1] - fiber[i]);
    }

    /** Collects knots: explicit anchors win over implicit ones (route start / fiber end). */
    public static final class Builder {
        private static final class Knot {
            final double route;
            final String label;
            final boolean explicit;

            Knot(double route, String label, boolean explicit) {
                this.route = route;
                this.label = label;
                this.explicit = explicit;
            }
        }

        private final TreeMap<Double, Knot> knots = new TreeMap<Double, Knot>();

        public void addAnchor(double fiberKm, double routeKm, String label) throws IOException {
            Knot existing = knots.get(fiberKm);
            if (existing != null && existing.explicit && Math.abs(existing.route - routeKm) > EPS_KM) {
                throw new IOException(String.format(Locale.ROOT,
                        "Two different anchors ('%s' and '%s') are set at the same fiber location %.3f km.",
                        existing.label, label, fiberKm));
            }
            knots.put(fiberKm, new Knot(routeKm, label, true));
        }

        public void addImplicit(double fiberKm, double routeKm, String label) {
            if (!knots.containsKey(fiberKm)) {
                knots.put(fiberKm, new Knot(routeKm, label, false));
            }
        }

        /**
         * @param extrapolate if true, locations after the last knot continue with the slope of the last segment
         * @throws IOException if the knots are not in the same order along the fiber and along the route
         */
        public FiberRouteMap build(boolean extrapolate) throws IOException {
            List<Double> f = new ArrayList<Double>(knots.keySet());
            double[] fiber = new double[f.size()];
            double[] route = new double[f.size()];
            String prevLabel = null;
            for (int i = 0; i < fiber.length; i++) {
                Knot k = knots.get(f.get(i));
                fiber[i] = f.get(i);
                route[i] = k.route;
                if (i > 0 && route[i] < route[i - 1] - EPS_KM) {
                    throw new IOException(String.format(Locale.ROOT,
                            "'%s' (fiber %.3f km) is located before '%s' (fiber %.3f km) on the route. "
                                    + "Check the anchors, or the direction of the route.",
                            k.label, fiber[i], prevLabel, fiber[i - 1]));
                }
                prevLabel = k.label;
            }
            return new FiberRouteMap(fiber, route, extrapolate);
        }
    }
}
