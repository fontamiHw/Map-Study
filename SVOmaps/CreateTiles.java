import java.io.Closeable;
import java.io.IOException;
import java.io.Writer;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.nio.file.StandardOpenOption;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.regex.Pattern;
import java.util.stream.Stream;

/**
 * Estrae le tile da file MBTiles (uno o diversi) nella cartella "map/tile", usata dalla pagina "Offline".
 * Versione Java di create-tiles.py: stesse opzioni, stessi file prodotti.
 *
 * <pre>
 * Uso (Java 11 o successivo, senza compilare e senza librerie esterne):
 *     java CreateTiles.java mappa.mbtiles [altra.mbtiles ...] [--output CARTELLA] [--force]
 *     java CreateTiles.java            (senza file: aggiorna solo l'elenco delle mappe)
 * </pre>
 *
 * Ogni file viene estratto in map/tile/&lt;nome del file&gt;/{z}/{x}/{y}.&lt;estensione&gt;
 * (schema XYZ usato da Leaflet), insieme a un file metadata.json con zoom e confini.
 * Alla fine viene riscritto map/tile/tiles.js, l'elenco delle mappe che l'app legge per mostrare
 * la pagina "Offline" (anche quando index.html viene aperto direttamente dal disco).
 * Il sorgente contiene solo caratteri ASCII (le lettere accentate dei messaggi sono scritte come escape
 * Unicode), quindi si compila con qualsiasi codifica predefinita, anche su Windows.
 *
 * Java non contiene un driver SQLite, quindi il file MBTiles (un database SQLite) viene letto
 * direttamente dalla classe {@link SqliteReader} qui sotto, in sola lettura.
 */
public class CreateTiles {

    static final Path PROJECT_ROOT = projectRoot();
    // Cartella di output predefinita: "map/tile" dentro il progetto
    static final Path DEFAULT_OUTPUT = PROJECT_ROOT.resolve("map").resolve("tile");
    static final String INDEX_FILE = "tiles.js";

    // Estensione dei file in base al campo "format" dei metadati MBTiles
    static final Map<String, String> EXTENSIONS = Map.of("png", "png", "jpg", "jpg", "jpeg", "jpg", "webp", "webp", "pbf", "pbf");
    // Formati che Leaflet sa mostrare come immagini (le tile vettoriali .pbf no)
    static final Set<String> RASTER_FORMATS = Set.of("png", "jpg", "webp");

    static final boolean INTERACTIVE = System.console() != null;

    /** La cartella che contiene questo file (CreateTiles.java o CreateTiles.class), come __file__ in Python. */
    static Path projectRoot() {
        try {
            Path p = Paths.get(CreateTiles.class.getProtectionDomain().getCodeSource().getLocation().toURI());
            return (Files.isDirectory(p) ? p : p.getParent()).toAbsolutePath().normalize();
        } catch (Exception e) {
            return Paths.get("").toAbsolutePath();
        }
    }

    // ------------------------------------------------------------------ estrazione

    /** Riceve le tile lette dal database. */
    interface TileSink {
        void tile(int z, long x, long yTms, byte[] data) throws IOException;
    }

    static Map<String, String> readMetadata(SqliteReader db) {
        Map<String, String> metadata = new HashMap<>();
        try {
            SqliteReader.Table table = db.table("metadata");
            if (table == null) return metadata;
            int name = table.column("name");
            int value = table.column("value");
            db.scan(table, (rowid, row) -> {
                if (row[name] != null) metadata.put(String.valueOf(row[name]), row[value] == null ? null : String.valueOf(row[value]));
            });
        } catch (IOException | RuntimeException e) {
            metadata.clear();
        }
        return metadata;
    }

    /**
     * Legge tutte le tile. Gestisce sia la tabella "tiles" semplice (MOBAC, gdal, ...) sia la variante
     * compressa di mbutil/TileMill, dove la vista "tiles" unisce le tabelle "map" e "images".
     */
    static void readTiles(SqliteReader db, TileSink sink) throws IOException {
        SqliteReader.Table tiles = db.table("tiles");
        if (tiles != null) {
            int z = tiles.column("zoom_level"), x = tiles.column("tile_column"), y = tiles.column("tile_row"), data = tiles.column("tile_data");
            db.scan(tiles, (rowid, row) -> sink.tile(toInt(row[z]), toLong(row[x]), toLong(row[y]), toBytes(row[data])));
            return;
        }
        SqliteReader.Table map = db.table("map");
        SqliteReader.Table images = db.table("images");
        if (!db.isView("tiles") || map == null || images == null) {
            throw new SqliteReader.FormatException("manca la tabella 'tiles'");
        }
        Map<String, List<long[]>> positions = new HashMap<>();
        int z = map.column("zoom_level"), x = map.column("tile_column"), y = map.column("tile_row"), id = map.column("tile_id");
        db.scan(map, (rowid, row) -> positions.computeIfAbsent(String.valueOf(row[id]), k -> new ArrayList<>())
                .add(new long[] {toLong(row[z]), toLong(row[x]), toLong(row[y])}));
        int data = images.column("tile_data"), imageId = images.column("tile_id");
        db.scan(images, (rowid, row) -> {
            for (long[] p : positions.getOrDefault(String.valueOf(row[imageId]), Collections.emptyList())) {
                sink.tile((int) p[0], p[1], p[2], toBytes(row[data]));
            }
        });
    }

    /** Determina l'estensione dai metadati o, in mancanza, dai primi byte della tile. */
    static String tileExtension(Map<String, String> metadata, byte[] firstTile) {
        String fmt = metadata.getOrDefault("format", "");
        fmt = fmt == null ? "" : fmt.toLowerCase(Locale.ROOT);
        if (EXTENSIONS.containsKey(fmt)) return EXTENSIONS.get(fmt);
        if (firstTile != null) {
            if (startsWith(firstTile, 0, new byte[] {(byte) 0x89, 'P', 'N', 'G'})) return "png";
            if (startsWith(firstTile, 0, new byte[] {(byte) 0xff, (byte) 0xd8})) return "jpg";
            if (startsWith(firstTile, 0, "RIFF".getBytes(StandardCharsets.US_ASCII))
                    && startsWith(firstTile, 8, "WEBP".getBytes(StandardCharsets.US_ASCII))) return "webp";
        }
        return "png";
    }

    /** "ovest,sud,est,nord" -> [ovest, sud, est, nord], oppure null se non valido. */
    static List<Object> parseBounds(String value) {
        if (value == null || value.isEmpty()) return null;
        String[] parts = value.split(",", -1);
        if (parts.length != 4) return null;
        List<Object> bounds = new ArrayList<>();
        try {
            for (String p : parts) bounds.add(Double.parseDouble(p.trim()));
        } catch (NumberFormatException e) {
            return null;
        }
        return bounds;
    }

    /** Percorso della cartella relativo a index.html, con le barre "/" usate dal browser. */
    static String webPath(Path folder) {
        return PROJECT_ROOT.relativize(folder.toAbsolutePath().normalize()).toString().replace('\\', '/');
    }

    static boolean extract(Path mbtilesPath, Path outputRoot, boolean force) throws IOException {
        String fileName = mbtilesPath.getFileName().toString();
        int dot = fileName.lastIndexOf('.');
        String name = dot > 0 ? fileName.substring(0, dot) : fileName;
        Path outputDir = outputRoot.resolve(name);

        if (Files.isDirectory(outputDir) && !isEmptyDir(outputDir) && !force) {
            System.out.println("Errore: la cartella '" + outputDir + "' esiste gi\u00e0. Usa --force per sovrascriverla.");
            return false;
        }

        try (SqliteReader db = new SqliteReader(mbtilesPath)) {
            Map<String, String> metadata = readMetadata(db);
            String[] ext = {null};
            long[] count = {0};
            TreeSet<Integer> zooms = new TreeSet<>();

            readTiles(db, (z, x, yTms, tileData) -> {
                if (ext[0] == null) {
                    ext[0] = tileExtension(metadata, tileData);
                    System.out.println("Estrazione di '" + mbtilesPath + "' in '" + outputDir + "' (formato " + ext[0] + ")...");
                }
                // Nota importante: L'MBTiles usa lo schema TMS (origine in basso a sinistra),
                // mentre Leaflet si aspetta la coordinata Y invertita (schema OSM/Google).
                // Convertiamo la Y di TMS in Y standard (OSM):
                long yOsm = (1L << z) - 1 - yTms;

                // Creazione della struttura di cartelle: output_dir/z/x/
                Path tileFolder = outputDir.resolve(String.valueOf(z)).resolve(String.valueOf(x));
                Files.createDirectories(tileFolder);

                // Scrittura del file binario dell'immagine (es. map/tile/mappa/12/2048/1405.png)
                Files.write(tileFolder.resolve(yOsm + "." + ext[0]), tileData == null ? new byte[0] : tileData);

                zooms.add(z);
                count[0]++;
                if (INTERACTIVE && count[0] % 1000 == 0) System.out.print("  " + count[0] + " tile...\r");
            });

            if (INTERACTIVE) System.out.print(" ".repeat(40) + "\r");
            if (count[0] == 0) {
                System.out.println("Errore: '" + mbtilesPath + "' non contiene tile.");
                return false;
            }

            Map<String, Object> info = new LinkedHashMap<>();
            info.put("name", metadata.getOrDefault("name", name));
            info.put("format", ext[0]);
            info.put("minzoom", zooms.first());
            info.put("maxzoom", zooms.last());
            info.put("bounds", parseBounds(metadata.get("bounds")));
            info.put("attribution", metadata.getOrDefault("attribution", ""));
            info.put("url", webPath(outputDir) + "/{z}/{x}/{y}." + ext[0]);
            info.put("tiles", count[0]);
            try (Writer w = Files.newBufferedWriter(outputDir.resolve("metadata.json"), StandardCharsets.UTF_8)) {
                w.write(Json.write(info));
            }

            System.out.println("Estrazione completata! Estratte " + count[0] + " tile (zoom " + zooms.first() + "\u2013" + zooms.last()
                    + ") nella cartella '" + outputDir + "'.");
            if (!RASTER_FORMATS.contains(ext[0])) {
                System.out.println("Attenzione: le tile '" + ext[0] + "' sono vettoriali e non possono essere mostrate nella pagina Offline.");
            }
            return true;
        } catch (SqliteReader.FormatException | RuntimeException e) {
            // RuntimeException: dati danneggiati (es. riferimenti fuori dalla pagina o valori non numerici).
            System.out.println("Errore: '" + mbtilesPath + "' non \u00e8 un file MBTiles valido (" + e.getMessage() + ").");
            return false;
        } catch (IOException e) {
            System.out.println("Errore durante l'estrazione di '" + mbtilesPath + "': " + e);
            return false;
        }
    }

    // ------------------------------------------------------------------ elenco delle mappe (tiles.js)

    /** Descrive una cartella {z}/{x}/{y} di tile; per le altre cartelle restituisce null. */
    @SuppressWarnings("unchecked")
    static Map<String, Object> describeTileset(Path folder) throws IOException {
        List<Integer> zooms = new ArrayList<>();
        for (Path d : listDir(folder)) {
            String n = d.getFileName().toString();
            if (isDigits(n) && Files.isDirectory(d)) zooms.add(Integer.parseInt(n));
        }
        if (zooms.isEmpty()) return null;
        Collections.sort(zooms);

        Map<String, Object> metadata = new HashMap<>();
        Path metaPath = folder.resolve("metadata.json");
        if (Files.isRegularFile(metaPath)) {
            try {
                Object parsed = Json.parse(Files.readString(metaPath, StandardCharsets.UTF_8));
                if (parsed instanceof Map) metadata = (Map<String, Object>) parsed;
            } catch (IOException | RuntimeException e) {
                metadata = new HashMap<>();
            }
        }

        String ext = metadata.get("format") instanceof String ? (String) metadata.get("format") : null;
        if (ext == null || ext.isEmpty()) {
            // Senza metadati l'estensione si ricava dal primo file trovato.
            try (Stream<Path> files = Files.walk(folder.resolve(String.valueOf(zooms.get(0))))) {
                ext = files.filter(Files::isRegularFile).findFirst().map(f -> {
                    String n = f.getFileName().toString();
                    int i = n.lastIndexOf('.');
                    return i >= 0 ? n.substring(i + 1).toLowerCase(Locale.ROOT) : "";
                }).orElse(null);
            }
        }
        ext = EXTENSIONS.getOrDefault(ext, ext);
        if (!RASTER_FORMATS.contains(ext)) return null;

        Object bounds = metadata.get("bounds");
        Object name = metadata.get("name");
        Object attribution = metadata.get("attribution");
        Map<String, Object> tileset = new LinkedHashMap<>();
        tileset.put("name", name instanceof String && !((String) name).isEmpty() ? name : folder.getFileName().toString());
        tileset.put("folder", folder.getFileName().toString());
        tileset.put("format", ext);
        tileset.put("minzoom", zooms.get(0));
        tileset.put("maxzoom", zooms.get(zooms.size() - 1));
        tileset.put("bounds", bounds instanceof List && ((List<?>) bounds).size() == 4 ? bounds : null);
        tileset.put("attribution", attribution != null ? attribution : "");
        tileset.put("url", webPath(folder) + "/{z}/{x}/{y}." + ext);
        return tileset;
    }

    /** Riscrive tiles.js con l'elenco delle mappe presenti in outputRoot. */
    static List<Map<String, Object>> writeIndex(Path outputRoot) throws IOException {
        if (!Files.isDirectory(outputRoot)) {
            System.out.println("Nessuna mappa offline: la cartella '" + outputRoot + "' non esiste.");
            return Collections.emptyList();
        }

        List<Map<String, Object>> tilesets = new ArrayList<>();
        Map<String, Object> rootSet = describeTileset(outputRoot);
        if (rootSet != null) tilesets.add(rootSet);
        for (Path folder : listDir(outputRoot)) {
            if (Files.isDirectory(folder) && !isDigits(folder.getFileName().toString())) {
                Map<String, Object> tileset = describeTileset(folder);
                if (tileset != null) tilesets.add(tileset);
            }
        }

        Path indexPath = outputRoot.resolve(INDEX_FILE);
        try (Writer w = Files.newBufferedWriter(indexPath, StandardCharsets.UTF_8)) {
            w.write("// Generato da create-tiles.py / CreateTiles.java: elenco delle mappe offline mostrate nella pagina \"Offline\".\n");
            w.write("window.SVOMAPS_OFFLINE_TILESETS = ");
            w.write(Json.write(tilesets));
            w.write(";\n");
        }

        List<String> names = new ArrayList<>();
        for (Map<String, Object> t : tilesets) names.add(String.valueOf(t.get("folder")));
        System.out.println("Elenco aggiornato: " + indexPath + " (" + tilesets.size() + " mappe: "
                + (names.isEmpty() ? "nessuna" : String.join(", ", names)) + ").");
        if (!outputRoot.toAbsolutePath().normalize().equals(DEFAULT_OUTPUT)) {
            System.out.println("Nota: la pagina Offline legge solo le mappe in '" + DEFAULT_OUTPUT + "'.");
        }
        return tilesets;
    }

    // ------------------------------------------------------------------ riga di comando

    static void usage() {
        System.out.println("uso: java CreateTiles.java [-h] [--output OUTPUT] [--force] [mbtiles ...]\n\n"
                + "Estrae le tile da file MBTiles nella cartella 'map/tile' (pagina Offline).\n\n"
                + "argomenti:\n"
                + "  mbtiles          uno o pi\u00f9 file .mbtiles da estrarre (senza file: aggiorna solo l'elenco)\n\n"
                + "opzioni:\n"
                + "  -h, --help       mostra questo aiuto ed esce\n"
                + "  --output OUTPUT  cartella di destinazione (predefinita: " + DEFAULT_OUTPUT + ")\n"
                + "  --force          sovrascrive le tile gi\u00e0 estratte");
    }

    public static void main(String[] args) throws IOException {
        List<Path> mbtiles = new ArrayList<>();
        Path output = DEFAULT_OUTPUT;
        boolean force = false;
        for (int i = 0; i < args.length; i++) {
            String a = args[i];
            if (a.equals("-h") || a.equals("--help")) {
                usage();
                return;
            } else if (a.equals("--force")) {
                force = true;
            } else if (a.equals("--output") || a.startsWith("--output=")) {
                String value = a.contains("=") ? a.substring(a.indexOf('=') + 1) : (i + 1 < args.length ? args[++i] : null);
                if (value == null || value.isEmpty()) {
                    System.out.println("Errore: --output richiede il nome di una cartella.");
                    System.exit(2);
                }
                output = Paths.get(value);
            } else if (a.startsWith("--")) {
                System.out.println("Errore: opzione sconosciuta " + a + " (usa --help).");
                System.exit(2);
            } else {
                mbtiles.add(Paths.get(a));
            }
        }

        boolean ok = true;
        for (Path path : mbtiles) {
            if (!Files.isRegularFile(path)) {
                System.out.println("Errore: File " + path + " non trovato.");
                ok = false;
                continue;
            }
            ok = extract(path, output, force) && ok;
        }

        writeIndex(output);
        System.exit(ok ? 0 : 1);
    }

    // ------------------------------------------------------------------ funzioni di supporto

    static List<Path> listDir(Path dir) throws IOException {
        List<Path> entries = new ArrayList<>();
        try (DirectoryStream<Path> stream = Files.newDirectoryStream(dir)) {
            for (Path p : stream) entries.add(p);
        }
        entries.sort((a, b) -> a.getFileName().toString().compareTo(b.getFileName().toString()));
        return entries;
    }

    static boolean isEmptyDir(Path dir) throws IOException {
        try (DirectoryStream<Path> stream = Files.newDirectoryStream(dir)) {
            return !stream.iterator().hasNext();
        }
    }

    static boolean isDigits(String s) {
        return !s.isEmpty() && s.chars().allMatch(c -> c >= '0' && c <= '9');
    }

    static boolean startsWith(byte[] data, int offset, byte[] prefix) {
        if (data.length < offset + prefix.length) return false;
        for (int i = 0; i < prefix.length; i++) if (data[offset + i] != prefix[i]) return false;
        return true;
    }

    static long toLong(Object v) {
        if (v instanceof Number) return ((Number) v).longValue();
        if (v instanceof String) return Long.parseLong(((String) v).trim());
        throw new IllegalArgumentException("valore numerico mancante");
    }

    static int toInt(Object v) {
        return (int) toLong(v);
    }

    static byte[] toBytes(Object v) {
        if (v instanceof byte[]) return (byte[]) v;
        if (v instanceof String) return ((String) v).getBytes(StandardCharsets.UTF_8);
        return null;
    }

    // ------------------------------------------------------------------ JSON (scrittura come json.dump(indent=2), lettura minima)

    static final class Json {
        static String write(Object value) {
            StringBuilder sb = new StringBuilder();
            write(sb, value, 0);
            return sb.toString();
        }

        private static void write(StringBuilder sb, Object v, int level) {
            if (v == null) {
                sb.append("null");
            } else if (v instanceof String) {
                string(sb, (String) v);
            } else if (v instanceof Boolean || v instanceof Integer || v instanceof Long) {
                sb.append(v);
            } else if (v instanceof Number) {
                double d = ((Number) v).doubleValue();
                sb.append(d == Math.rint(d) && Math.abs(d) < 1e16 ? String.format(Locale.ROOT, "%.1f", d) : Double.toString(d));
            } else if (v instanceof Map) {
                Map<?, ?> m = (Map<?, ?>) v;
                if (m.isEmpty()) {
                    sb.append("{}");
                    return;
                }
                sb.append("{\n");
                int i = 0;
                for (Map.Entry<?, ?> e : m.entrySet()) {
                    indent(sb, level + 1);
                    string(sb, String.valueOf(e.getKey()));
                    sb.append(": ");
                    write(sb, e.getValue(), level + 1);
                    sb.append(++i < m.size() ? ",\n" : "\n");
                }
                indent(sb, level);
                sb.append('}');
            } else if (v instanceof List) {
                List<?> l = (List<?>) v;
                if (l.isEmpty()) {
                    sb.append("[]");
                    return;
                }
                sb.append("[\n");
                for (int i = 0; i < l.size(); i++) {
                    indent(sb, level + 1);
                    write(sb, l.get(i), level + 1);
                    sb.append(i + 1 < l.size() ? ",\n" : "\n");
                }
                indent(sb, level);
                sb.append(']');
            } else {
                string(sb, v.toString());
            }
        }

        private static void indent(StringBuilder sb, int level) {
            sb.append("  ".repeat(level));
        }

        private static void string(StringBuilder sb, String s) {
            sb.append('"');
            for (int i = 0; i < s.length(); i++) {
                char c = s.charAt(i);
                switch (c) {
                    case '"': sb.append("\\\""); break;
                    case '\\': sb.append("\\\\"); break;
                    case '\n': sb.append("\\n"); break;
                    case '\r': sb.append("\\r"); break;
                    case '\t': sb.append("\\t"); break;
                    case '\b': sb.append("\\b"); break;
                    case '\f': sb.append("\\f"); break;
                    default:
                        if (c < 0x20) sb.append(String.format("\\u%04x", (int) c));
                        else sb.append(c);
                }
            }
            sb.append('"');
        }

        static Object parse(String text) {
            Json.Parser p = new Json.Parser(text);
            Object v = p.value();
            p.skipSpace();
            if (p.pos != text.length()) throw p.error();
            return v;
        }

        private static final class Parser {
            final String s;
            int pos;

            Parser(String s) {
                this.s = s;
            }

            IllegalArgumentException error() {
                return new IllegalArgumentException("JSON non valido alla posizione " + pos);
            }

            void skipSpace() {
                while (pos < s.length() && Character.isWhitespace(s.charAt(pos))) pos++;
            }

            boolean take(char c) {
                skipSpace();
                if (pos < s.length() && s.charAt(pos) == c) {
                    pos++;
                    return true;
                }
                return false;
            }

            void expect(char c) {
                if (!take(c)) throw error();
            }

            Object value() {
                skipSpace();
                if (pos >= s.length()) throw error();
                char c = s.charAt(pos);
                if (c == '{') {
                    pos++;
                    Map<String, Object> m = new LinkedHashMap<>();
                    if (take('}')) return m;
                    do {
                        skipSpace();
                        String key = str();
                        expect(':');
                        m.put(key, value());
                    } while (take(','));
                    expect('}');
                    return m;
                }
                if (c == '[') {
                    pos++;
                    List<Object> l = new ArrayList<>();
                    if (take(']')) return l;
                    do l.add(value()); while (take(','));
                    expect(']');
                    return l;
                }
                if (c == '"') return str();
                if (s.startsWith("true", pos)) { pos += 4; return Boolean.TRUE; }
                if (s.startsWith("false", pos)) { pos += 5; return Boolean.FALSE; }
                if (s.startsWith("null", pos)) { pos += 4; return null; }
                int start = pos;
                while (pos < s.length() && "+-0123456789.eE".indexOf(s.charAt(pos)) >= 0) pos++;
                String num = s.substring(start, pos);
                if (num.isEmpty()) throw error();
                try {
                    return num.matches("-?\\d+") ? (Object) Long.parseLong(num) : (Object) Double.parseDouble(num);
                } catch (NumberFormatException e) {
                    throw error();
                }
            }

            String str() {
                if (pos >= s.length() || s.charAt(pos) != '"') throw error();
                pos++;
                StringBuilder sb = new StringBuilder();
                while (pos < s.length()) {
                    char c = s.charAt(pos++);
                    if (c == '"') return sb.toString();
                    if (c != '\\') {
                        sb.append(c);
                        continue;
                    }
                    if (pos >= s.length()) break;
                    char e = s.charAt(pos++);
                    switch (e) {
                        case 'n': sb.append('\n'); break;
                        case 'r': sb.append('\r'); break;
                        case 't': sb.append('\t'); break;
                        case 'b': sb.append('\b'); break;
                        case 'f': sb.append('\f'); break;
                        case 'u':
                            if (pos + 4 > s.length()) throw error();
                            sb.append((char) Integer.parseInt(s.substring(pos, pos + 4), 16));
                            pos += 4;
                            break;
                        default: sb.append(e);
                    }
                }
                throw error();
            }
        }
    }

    // ------------------------------------------------------------------ lettore SQLite (sola lettura)

    /**
     * Legge le tabelle di un file SQLite seguendo il formato documentato su https://www.sqlite.org/fileformat2.html:
     * pagine b-tree delle tabelle, record con varint e pagine di overflow per i dati lunghi (le immagini).
     * Basta per i file MBTiles; non gestisce le tabelle WITHOUT ROWID e neppure le modifiche non ancora
     * salvate in un file -wal.
     */
    static final class SqliteReader implements Closeable {

        static final class FormatException extends IOException {
            private static final long serialVersionUID = 1L;

            FormatException(String message) {
                super(message);
            }
        }

        /** Riceve le righe di una tabella: rowid e valori delle colonne. */
        interface RowSink {
            void row(long rowid, Object[] values) throws IOException;
        }

        static final class Table {
            final String name;
            final int rootPage;
            final List<String> columns;
            final int rowidColumn;

            Table(String name, int rootPage, List<String> columns, int rowidColumn) {
                this.name = name;
                this.rootPage = rootPage;
                this.columns = columns;
                this.rowidColumn = rowidColumn;
            }

            int column(String column) throws FormatException {
                for (int i = 0; i < columns.size(); i++) if (columns.get(i).equalsIgnoreCase(column)) return i;
                throw new FormatException("manca la colonna '" + column + "' nella tabella '" + name + "'");
            }
        }

        private static final Pattern INTEGER_PRIMARY_KEY = Pattern.compile("(?i)^\\S+\\s+integer\\s+primary\\s+key\\b.*");
        private static final Pattern CONSTRAINT = Pattern.compile("(?i)^(constraint|primary|unique|check|foreign)\\b.*");

        private final FileChannel channel;
        private final int pageSize;
        private final int usableSize;
        private final long pageCount;
        private final Charset charset;
        private final Map<String, Table> tables = new HashMap<>();
        private final Set<String> views = new TreeSet<>(String.CASE_INSENSITIVE_ORDER);

        SqliteReader(Path path) throws IOException {
            channel = FileChannel.open(path, StandardOpenOption.READ);
            try {
                ByteBuffer header = ByteBuffer.allocate(100);
                readFully(header, 0);
                if (!new String(header.array(), 0, 16, StandardCharsets.US_ASCII).equals("SQLite format 3\0")) {
                    throw new FormatException("non \u00e8 un database SQLite");
                }
                int size = Short.toUnsignedInt(header.getShort(16));
                pageSize = size == 1 ? 65536 : size;
                if (pageSize < 512 || Integer.bitCount(pageSize) != 1) throw new FormatException("dimensione pagina non valida");
                usableSize = pageSize - Byte.toUnsignedInt(header.get(20));
                pageCount = channel.size() / pageSize;
                switch (header.getInt(56)) {
                    case 2: charset = StandardCharsets.UTF_16LE; break;
                    case 3: charset = StandardCharsets.UTF_16BE; break;
                    default: charset = StandardCharsets.UTF_8;
                }
                if (header.get(18) == 2 && hasWalData(path)) {
                    System.out.println("Attenzione: '" + path + "' ha un file -wal: le ultime modifiche potrebbero mancare. "
                            + "Apri e chiudi il file con SQLite per salvarle nel database.");
                }
                readSchema();
            } catch (IOException | RuntimeException e) {
                channel.close();
                if (e instanceof FormatException) throw e;
                throw new FormatException(e.getMessage() != null ? e.getMessage() : e.toString());
            }
        }

        private static boolean hasWalData(Path path) {
            try {
                return Files.size(Paths.get(path + "-wal")) > 0;
            } catch (NoSuchFileException e) {
                return false;
            } catch (IOException e) {
                return true;
            }
        }

        Table table(String name) {
            return tables.get(name.toLowerCase(Locale.ROOT));
        }

        boolean isView(String name) {
            return views.contains(name);
        }

        @Override
        public void close() throws IOException {
            channel.close();
        }

        private void readSchema() throws IOException {
            // sqlite_master: type, name, tbl_name, rootpage, sql
            scanPage(1, (rowid, v) -> {
                String type = String.valueOf(v[0]);
                String name = String.valueOf(v[1]);
                if (type.equals("view")) views.add(name);
                if (!type.equals("table") || !(v[3] instanceof Long) || v[4] == null) return;
                String sql = String.valueOf(v[4]);
                if (sql.toUpperCase(Locale.ROOT).replaceAll("\\s+", " ").contains("WITHOUT ROWID")) return;
                List<String> columns = new ArrayList<>();
                int rowidColumn = -1;
                for (String def : columnDefinitions(sql)) {
                    if (CONSTRAINT.matcher(def).matches()) continue;
                    if (INTEGER_PRIMARY_KEY.matcher(def).matches()) rowidColumn = columns.size();
                    columns.add(unquote(def.split("\\s+")[0]));
                }
                tables.put(name.toLowerCase(Locale.ROOT), new Table(name, (int) (long) (Long) v[3], columns, rowidColumn));
            }, 0);
        }

        /** Le definizioni tra le parentesi di CREATE TABLE, separate dalle virgole esterne. */
        private static List<String> columnDefinitions(String sql) {
            List<String> defs = new ArrayList<>();
            int open = sql.indexOf('('), close = sql.lastIndexOf(')');
            if (open < 0 || close < open) return defs;
            int depth = 0, start = open + 1;
            char quote = 0;
            for (int i = open + 1; i < close; i++) {
                char c = sql.charAt(i);
                if (quote != 0) {
                    if (c == quote) quote = 0;
                } else if (c == '"' || c == '\'' || c == '`') {
                    quote = c;
                } else if (c == '[') {
                    quote = ']';
                } else if (c == '(') {
                    depth++;
                } else if (c == ')') {
                    depth--;
                } else if (c == ',' && depth == 0) {
                    defs.add(sql.substring(start, i).trim());
                    start = i + 1;
                }
            }
            defs.add(sql.substring(start, close).trim());
            defs.removeIf(String::isEmpty);
            return defs;
        }

        private static String unquote(String name) {
            if (name.length() >= 2 && "\"'`[".indexOf(name.charAt(0)) >= 0) return name.substring(1, name.length() - 1);
            return name;
        }

        /** Legge tutte le righe della tabella, nell'ordine del rowid. */
        void scan(Table table, RowSink sink) throws IOException {
            int n = table.columns.size();
            scanPage(table.rootPage, (rowid, values) -> {
                Object[] row = values.length == n ? values : Arrays.copyOf(values, n);
                if (table.rowidColumn >= 0) row[table.rowidColumn] = rowid;
                sink.row(rowid, row);
            }, 0);
        }

        private void scanPage(long pageNumber, RowSink sink, int depth) throws IOException {
            if (depth > 64) throw new FormatException("b-tree troppo profondo");
            ByteBuffer page = readPage(pageNumber);
            int hdr = pageNumber == 1 ? 100 : 0;
            int type = Byte.toUnsignedInt(page.get(hdr));
            int cells = Short.toUnsignedInt(page.getShort(hdr + 3));
            if (type == 0x05) {
                // Pagina interna: per ogni cella il figlio a sinistra, poi il figlio all'estrema destra.
                for (int i = 0; i < cells; i++) {
                    int cell = Short.toUnsignedInt(page.getShort(hdr + 12 + 2 * i));
                    scanPage(Integer.toUnsignedLong(page.getInt(cell)), sink, depth + 1);
                }
                scanPage(Integer.toUnsignedLong(page.getInt(hdr + 8)), sink, depth + 1);
            } else if (type == 0x0D) {
                for (int i = 0; i < cells; i++) {
                    int[] pos = {Short.toUnsignedInt(page.getShort(hdr + 8 + 2 * i))};
                    long payloadSize = varint(page, pos);
                    long rowid = varint(page, pos);
                    sink.row(rowid, parseRecord(payload(page, pos[0], payloadSize)));
                }
            } else {
                throw new FormatException("pagina " + pageNumber + " di tipo inatteso " + type);
            }
        }

        /** Il contenuto della cella: la parte nella pagina e le eventuali pagine di overflow. */
        private byte[] payload(ByteBuffer page, int offset, long size) throws IOException {
            if (size > Integer.MAX_VALUE - 16) throw new FormatException("riga troppo grande");
            int total = (int) size;
            byte[] out = new byte[total];
            int maxLocal = usableSize - 35;
            int local = total;
            if (total > maxLocal) {
                int minLocal = (usableSize - 12) * 32 / 255 - 23;
                int k = minLocal + (total - minLocal) % (usableSize - 4);
                local = k <= maxLocal ? k : minLocal;
            }
            System.arraycopy(page.array(), offset, out, 0, local);
            int done = local;
            long next = local < total ? Integer.toUnsignedLong(page.getInt(offset + local)) : 0;
            while (done < total) {
                if (next == 0) throw new FormatException("catena di overflow interrotta");
                ByteBuffer overflow = readPage(next);
                int chunk = Math.min(total - done, usableSize - 4);
                System.arraycopy(overflow.array(), 4, out, done, chunk);
                done += chunk;
                next = Integer.toUnsignedLong(overflow.getInt(0));
            }
            return out;
        }

        private Object[] parseRecord(byte[] record) throws FormatException {
            ByteBuffer buf = ByteBuffer.wrap(record);
            int[] pos = {0};
            long headerSize = varint(buf, pos);
            List<Long> types = new ArrayList<>();
            while (pos[0] < headerSize) types.add(varint(buf, pos));
            Object[] values = new Object[types.size()];
            int data = (int) headerSize;
            for (int i = 0; i < values.length; i++) {
                long t = types.get(i);
                int len;
                if (t == 0 || t == 8 || t == 9) {
                    values[i] = t == 0 ? null : (Object) (t - 8);
                    continue;
                } else if (t >= 1 && t <= 6) {
                    len = new int[] {0, 1, 2, 3, 4, 6, 8}[(int) t];
                    long v = 0;
                    for (int b = 0; b < len; b++) v = (v << 8) | Byte.toUnsignedInt(record[data + b]);
                    values[i] = (v << (64 - 8 * len)) >> (64 - 8 * len);
                } else if (t == 7) {
                    len = 8;
                    values[i] = buf.getDouble(data);
                } else if (t >= 12) {
                    len = (int) ((t - (t % 2 == 0 ? 12 : 13)) / 2);
                    if (data + len > record.length) throw new FormatException("record non valido");
                    values[i] = t % 2 == 0 ? Arrays.copyOfRange(record, data, data + len) : new String(record, data, len, charset);
                } else {
                    throw new FormatException("tipo di colonna non valido " + t);
                }
                data += len;
            }
            return values;
        }

        private static long varint(ByteBuffer buf, int[] pos) {
            long v = 0;
            for (int i = 0; i < 8; i++) {
                int b = Byte.toUnsignedInt(buf.get(pos[0]++));
                v = (v << 7) | (b & 0x7f);
                if ((b & 0x80) == 0) return v;
            }
            return (v << 8) | Byte.toUnsignedInt(buf.get(pos[0]++));
        }

        private ByteBuffer readPage(long number) throws IOException {
            if (number < 1 || number > pageCount) throw new FormatException("riferimento alla pagina " + number + " fuori dal file");
            ByteBuffer page = ByteBuffer.allocate(pageSize);
            readFully(page, (number - 1) * pageSize);
            return page;
        }

        private void readFully(ByteBuffer buf, long position) throws IOException {
            while (buf.hasRemaining()) {
                int n = channel.read(buf, position + buf.position());
                if (n < 0) throw new FormatException("file troncato");
            }
            buf.flip();
        }
    }
}
