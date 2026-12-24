package src.OTDR.model;

import java.io.File;
import java.util.List;

/** Outcome of {@link KmzProcessor#process}. */
public final class ProcessingResult {
    private final File outputFile;
    private final int placedCount;
    private final List<OtdrEvent> skipped;
    private final double routeLengthKm;
    private final double scale;
    private final boolean scaledToFiberEnd;
    private final int anchorCount;
    private final List<String> warnings;

    ProcessingResult(File outputFile, int placedCount, List<OtdrEvent> skipped, double routeLengthKm,
                     double scale, boolean scaledToFiberEnd, int anchorCount, List<String> warnings) {
        this.outputFile = outputFile;
        this.placedCount = placedCount;
        this.skipped = skipped;
        this.routeLengthKm = routeLengthKm;
        this.scale = scale;
        this.scaledToFiberEnd = scaledToFiberEnd;
        this.anchorCount = anchorCount;
        this.warnings = warnings;
    }

    public File getOutputFile() {
        return outputFile;
    }

    public int getPlacedCount() {
        return placedCount;
    }

    /** Events that fall outside the route and were not added. */
    public List<OtdrEvent> getSkipped() {
        return skipped;
    }

    public double getRouteLengthKm() {
        return routeLengthKm;
    }

    /** Overall route km per fiber km (routeLength / fiberEnd); 1.0 when there is no fiberEnd event. */
    public double getScale() {
        return scale;
    }

    public boolean isScaledToFiberEnd() {
        return scaledToFiberEnd;
    }

    /** Number of events that were pinned to a KMZ placemark. */
    public int getAnchorCount() {
        return anchorCount;
    }

    /** Non-fatal problems, e.g. an anchor placemark that is far from the route. */
    public List<String> getWarnings() {
        return warnings;
    }
}
