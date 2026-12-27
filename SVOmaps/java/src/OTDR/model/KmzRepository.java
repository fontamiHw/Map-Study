package src.OTDR.model;

import java.io.File;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/** Finds the KMZ files available in the SVOmaps/upload folder. Contains no UI code. */
public class KmzRepository {
    /**
     * Default folder that is scanned for KMZ files. Relative to the working directory the app is
     * started from ({@code SVOmaps/java} via build-and-run), which is the sibling {@code upload}
     * folder.
     */
    public static final String DEFAULT_UPLOAD_DIR = "SVOmaps/upload";

    /** Sub-folder of the upload folder that receives the processed files. */
    public static final String OUTPUT_SUBDIR = "OTDR";

    private final File uploadDir;

    public KmzRepository() {
        this(new File(DEFAULT_UPLOAD_DIR));
    }

    public KmzRepository(File uploadDir) {
        this.uploadDir = uploadDir;
    }

    public File getUploadDir() {
        return uploadDir;
    }

    /** Folder (upload/OTDR) where processed KMZ files are saved. */
    public File getOutputDir() {
        return new File(uploadDir, OUTPUT_SUBDIR);
    }

    /**
     * All *.kmz files under the upload folder (recursive, including the output folder so an already
     * processed KMZ can be processed again), sorted by path. Empty if the folder is missing.
     */
    public List<File> listKmzFiles() {
        List<File> result = new ArrayList<File>();
        if (uploadDir.isDirectory()) {
            collect(uploadDir, result);
        }
        Collections.sort(result);
        return result;
    }

    /** Path of the file relative to the upload folder, for display. */
    public String relativeName(File file) {
        return uploadDir.toPath().relativize(file.toPath()).toString();
    }

    private static void collect(File dir, List<File> out) {
        File[] children = dir.listFiles();
        if (children == null) {
            return;
        }
        for (File f : children) {
            if (f.isDirectory()) {
                collect(f, out);
            } else if (f.getName().toLowerCase().endsWith(".kmz")) {
                out.add(f);
            }
        }
    }
}
