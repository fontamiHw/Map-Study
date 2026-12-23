package src.OTDR.model;

import de.micromata.opengis.kml.v_2_2_0.Coordinate;
import de.micromata.opengis.kml.v_2_2_0.Document;
import de.micromata.opengis.kml.v_2_2_0.ExtendedData;
import de.micromata.opengis.kml.v_2_2_0.Feature;
import de.micromata.opengis.kml.v_2_2_0.Folder;
import de.micromata.opengis.kml.v_2_2_0.Geometry;
import de.micromata.opengis.kml.v_2_2_0.Kml;
import de.micromata.opengis.kml.v_2_2_0.LineString;
import de.micromata.opengis.kml.v_2_2_0.MultiGeometry;
import de.micromata.opengis.kml.v_2_2_0.Placemark;
import de.micromata.opengis.kml.v_2_2_0.Point;
import de.micromata.opengis.kml.v_2_2_0.gx.MultiTrack;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Enumeration;
import java.util.List;
import java.util.Locale;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import java.util.zip.ZipOutputStream;

/**
 * Places OTDR events on the route of a KMZ and saves the result as a new KMZ.
 *
 * <p>The KML is read and written with JAK (javaapiforkml); distances along the route and the
 * position of each event are computed with GeographicLib on the WGS84 ellipsoid.
 *
 * <p>Event locations are in km of fiber. If a fiberEnd event exists, locations are scaled by
 * {@code routeLength / fiberEnd} so the fiber end lands on the end of the route; otherwise they
 * are used as route km as they are. All other entries of the KMZ (icons...) are copied unchanged.
 */
public class KmzProcessor {

    /**
     * @param source    the KMZ to read
     * @param events    the events to place
     * @param outputDir folder where the new KMZ is written (created if missing)
     */
    public ProcessingResult process(File source, OtdrEvents events, File outputDir) throws IOException {
        try (ZipFile zip = new ZipFile(source)) {
            ZipEntry kmlEntry = findKmlEntry(zip);
            if (kmlEntry == null) {
                throw new IOException("No .kml file found inside " + source.getName());
            }
            Kml kml = Kml.unmarshal(new ByteArrayInputStream(readAll(zip.getInputStream(kmlEntry))));
            if (kml == null || kml.getFeature() == null) {
                throw new IOException("The KML inside " + source.getName() + " could not be read.");
            }

            List<List<double[]>> parts = new ArrayList<List<double[]>>();
            collectRoute(kml.getFeature(), parts);
            Track track = Track.fromParts(parts);
            if (track.isEmpty()) {
                throw new IOException("The KMZ has no route (LineString or gx:Track) to place events on.");
            }

            double routeKm = track.length() / 1000.0;
            double fiberEndKm = 0;
            for (OtdrEvent e : events.getAll()) {
                if (e.getType() == EventType.FIBER_END) {
                    fiberEndKm = Math.max(fiberEndKm, e.getLocation());
                }
            }
            boolean scaled = fiberEndKm > 0;
            double scale = scaled ? routeKm / fiberEndKm : 1.0;

            List<Feature> target = targetFeatures(kml);
            List<OtdrEvent> skipped = new ArrayList<OtdrEvent>();
            int placed = 0;
            for (OtdrEvent e : events.getAll()) {
                double routeEventKm = e.getLocation() * scale;
                double[] p = track.pointAtDistance(routeEventKm * 1000.0);
                if (p == null) {
                    skipped.add(e);
                    continue;
                }
                target.add(placemark(e, p, routeEventKm, scale, scaled));
                placed++;
            }

            if (!outputDir.isDirectory() && !outputDir.mkdirs()) {
                throw new IOException("Cannot create folder " + outputDir);
            }
            File output = new File(outputDir, baseName(source) + "_OTDR.kmz");
            ByteArrayOutputStream newKml = new ByteArrayOutputStream();
            if (!kml.marshal(newKml)) {
                throw new IOException("Could not write the new KML.");
            }
            writeKmz(zip, kmlEntry, newKml.toByteArray(), output);
            return new ProcessingResult(output, placed, skipped, routeKm, scale, scaled);
        }
    }

    // ------------------------------------------------------------------ reading the route

    /** Walks the KML tree in document order and collects every LineString / gx:Track as a route part. */
    private static void collectRoute(Feature feature, List<List<double[]>> parts) {
        if (feature instanceof Document) {
            for (Feature f : ((Document) feature).getFeature()) {
                collectRoute(f, parts);
            }
        } else if (feature instanceof Folder) {
            for (Feature f : ((Folder) feature).getFeature()) {
                collectRoute(f, parts);
            }
        } else if (feature instanceof Placemark) {
            collectRoute(((Placemark) feature).getGeometry(), parts);
        }
    }

    private static void collectRoute(Geometry geometry, List<List<double[]>> parts) {
        if (geometry instanceof LineString) {
            List<double[]> part = new ArrayList<double[]>();
            for (Coordinate c : ((LineString) geometry).getCoordinates()) {
                part.add(new double[] {c.getLongitude(), c.getLatitude(), c.getAltitude()});
            }
            parts.add(part);
        } else if (geometry instanceof de.micromata.opengis.kml.v_2_2_0.gx.Track) {
            parts.add(trackPart((de.micromata.opengis.kml.v_2_2_0.gx.Track) geometry));
        } else if (geometry instanceof MultiTrack) {
            for (de.micromata.opengis.kml.v_2_2_0.gx.Track t : ((MultiTrack) geometry).getTrack()) {
                parts.add(trackPart(t));
            }
        } else if (geometry instanceof MultiGeometry) {
            for (Geometry g : ((MultiGeometry) geometry).getGeometry()) {
                collectRoute(g, parts);
            }
        }
    }

    /** gx:Track has one {@code <gx:coord>lon lat alt</gx:coord>} per vertex. */
    private static List<double[]> trackPart(de.micromata.opengis.kml.v_2_2_0.gx.Track track) {
        List<double[]> part = new ArrayList<double[]>();
        for (String coord : track.getCoord()) {
            String[] t = coord.trim().split("\\s+");
            if (t.length < 2) {
                continue;
            }
            try {
                double alt = t.length > 2 ? Double.parseDouble(t[2]) : 0;
                part.add(new double[] {Double.parseDouble(t[0]), Double.parseDouble(t[1]), alt});
            } catch (NumberFormatException ignored) {
                // skip malformed vertex
            }
        }
        return part;
    }

    // ------------------------------------------------------------------ writing the events

    /** The feature list that receives the new placemarks: the Document or Folder of the KML. */
    private static List<Feature> targetFeatures(Kml kml) {
        Feature root = kml.getFeature();
        if (root instanceof Document) {
            return ((Document) root).getFeature();
        }
        if (root instanceof Folder) {
            return ((Folder) root).getFeature();
        }
        // The KML is a single Placemark: wrap it in a Document.
        Document wrapper = new Document();
        wrapper.getFeature().add(root);
        kml.setFeature(wrapper);
        return wrapper.getFeature();
    }

    private static Placemark placemark(OtdrEvent e, double[] p, double routeEventKm, double scale, boolean scaled) {
        String type = e.getType().toString();
        String description = "OTDR event: " + type
                + "\nFiber location: " + fmt(e.getLocation(), 3) + " km"
                + "\nRoute distance: " + fmt(routeEventKm, 3) + " km"
                + "\nScale (route/fiber): " + fmt(scale, 4) + (scaled ? "" : " (not calibrated: no fiberEnd event)");

        Placemark pm = new Placemark()
                .withName("OTDR " + type + " @ " + fmt(e.getLocation(), 3) + " km")
                .withDescription(description);
        ExtendedData data = pm.createAndSetExtendedData();
        data.createAndAddData(emoji(e.getType())).withName("emoji");
        data.createAndAddData(type).withName("otdr_type");
        data.createAndAddData(fmt(e.getLocation(), 3)).withName("otdr_location_km");
        Point point = pm.createAndSetPoint();
        point.addToCoordinates(round(p[0], 6), round(p[1], 6), round(p[2], 1));
        return pm;
    }

    private static double round(double v, int decimals) {
        double f = Math.pow(10, decimals);
        return Math.round(v * f) / f;
    }

    private static String emoji(EventType type) {
        switch (type) {
            case LOSS:
                return "\uD83D\uDD3B"; // red triangle pointing down
            case REFLECTION:
                return "\uD83D\uDD06"; // bright button
            case BOTH:
                return "\u26A1"; // high voltage
            default:
                return "\uD83C\uDFC1"; // chequered flag
        }
    }

    // ------------------------------------------------------------------ zip helpers

    private static ZipEntry findKmlEntry(ZipFile zip) {
        ZipEntry first = null;
        Enumeration<? extends ZipEntry> entries = zip.entries();
        while (entries.hasMoreElements()) {
            ZipEntry e = entries.nextElement();
            if (e.isDirectory() || !e.getName().toLowerCase(Locale.ROOT).endsWith(".kml")) {
                continue;
            }
            if (e.getName().equalsIgnoreCase("doc.kml")) {
                return e;
            }
            if (first == null) {
                first = e;
            }
        }
        return first;
    }

    /** Copies every entry of the source KMZ, replacing the content of the KML entry. */
    private static void writeKmz(ZipFile source, ZipEntry kmlEntry, byte[] newKml, File output) throws IOException {
        try (ZipOutputStream out = new ZipOutputStream(new FileOutputStream(output))) {
            Enumeration<? extends ZipEntry> entries = source.entries();
            while (entries.hasMoreElements()) {
                ZipEntry e = entries.nextElement();
                ZipEntry copy = new ZipEntry(e.getName());
                copy.setTime(e.getTime());
                out.putNextEntry(copy);
                if (!e.isDirectory()) {
                    out.write(e.getName().equals(kmlEntry.getName()) ? newKml : readAll(source.getInputStream(e)));
                }
                out.closeEntry();
            }
        }
    }

    private static byte[] readAll(InputStream in) throws IOException {
        try (InputStream is = in) {
            ByteArrayOutputStream buf = new ByteArrayOutputStream();
            byte[] chunk = new byte[8192];
            int n;
            while ((n = is.read(chunk)) > 0) {
                buf.write(chunk, 0, n);
            }
            return buf.toByteArray();
        }
    }

    private static String baseName(File f) {
        String n = f.getName();
        int dot = n.lastIndexOf('.');
        return dot > 0 ? n.substring(0, dot) : n;
    }

    private static String fmt(double v, int decimals) {
        return String.format(Locale.ROOT, "%." + decimals + "f", v);
    }
}
