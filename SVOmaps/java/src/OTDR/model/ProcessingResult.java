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

    ProcessingResult(File outputFile, int placedCount, List<OtdrEvent> skipped,
                     double routeLengthKm, double scale, boolean scaledToFiberEnd) {
        this.outputFile = outputFile;
        this.placedCount = placedCount;
        this.skipped = skipped;
        this.routeLengthKm = routeLengthKm;
        this.scale = scale;
        this.scaledToFiberEnd = scaledToFiberEnd;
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

    /** Route km per fiber km (1.0 when no fiberEnd event was available to calibrate). */
    public double getScale() {
        return scale;
    }

    public boolean isScaledToFiberEnd() {
        return scaledToFiberEnd;
    }
}
