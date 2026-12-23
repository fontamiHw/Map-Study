package src.OTDR.model;

import java.io.File;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/** Finds the KMZ files available in the SVOmaps/upload folder. Contains no UI code. */
public class KmzRepository {
    /** Default folder that is scanned for KMZ files. */
    public static final String DEFAULT_UPLOAD_DIR =
            "C:\\Users\\mfontane\\OneDrive - Cisco\\Documents\\MyProject\\Map Study\\SVOmaps\\upload";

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
     * All *.kmz files under the upload folder (recursive), sorted by path. Empty if the folder is missing.
     * The output folder is skipped so already processed files are not offered as input.
     */
    public List<File> listKmzFiles() {
        List<File> result = new ArrayList<File>();
        if (uploadDir.isDirectory()) {
            collect(uploadDir, getOutputDir(), result);
        }
        Collections.sort(result);
        return result;
    }

    /** Path of the file relative to the upload folder, for display. */
    public String relativeName(File file) {
        return uploadDir.toPath().relativize(file.toPath()).toString();
    }

    private static void collect(File dir, File skipDir, List<File> out) {
        File[] children = dir.listFiles();
        if (children == null) {
            return;
        }
        for (File f : children) {
            if (f.isDirectory()) {
                if (!f.equals(skipDir)) {
                    collect(f, skipDir, out);
                }
            } else if (f.getName().toLowerCase().endsWith(".kmz")) {
                out.add(f);
            }
        }
    }
}
