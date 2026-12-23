package src.ui;

import src.OTDR.model.EventType;
import src.OTDR.model.KmzProcessor;
import src.OTDR.model.KmzRepository;
import src.OTDR.model.OtdrEvent;
import src.OTDR.model.OtdrEvents;
import src.OTDR.model.ProcessingResult;

import javax.swing.BorderFactory;
import javax.swing.JButton;
import javax.swing.JComboBox;
import javax.swing.JFrame;
import javax.swing.JLabel;
import javax.swing.JOptionPane;
import javax.swing.JPanel;
import javax.swing.JScrollPane;
import javax.swing.JTable;
import javax.swing.JTextField;
import javax.swing.table.DefaultTableModel;
import java.awt.BorderLayout;
import java.awt.FlowLayout;
import java.io.File;
import java.io.IOException;
import java.util.Locale;

/** Main window: lets the user create OtdrEvent entries and shows the current list. */
public class OtdrEventsFrame extends JFrame {
    private final OtdrEvents events = new OtdrEvents();
    private final JLabel selectedKmzLabel = new JLabel("Selected KMZ: (none)");
    private File selectedKmz;

    private final JTextField locationField = new JTextField(10);
    private final JComboBox<EventType> typeCombo = new JComboBox<EventType>(EventType.values());
    private final DefaultTableModel tableModel = new DefaultTableModel(new Object[] {"Location (km)", "Type"}, 0) {
        @Override
        public boolean isCellEditable(int row, int column) {
            return false;
        }
    };

    public OtdrEventsFrame() {
        super("OTDR Events");
        setDefaultCloseOperation(EXIT_ON_CLOSE);

        JPanel form = new JPanel(new FlowLayout(FlowLayout.LEFT));
        form.setBorder(BorderFactory.createEmptyBorder(5, 5, 5, 5));
        form.add(new JLabel("Location (km):"));
        form.add(locationField);
        form.add(new JLabel("Type:"));
        form.add(typeCombo);
        JButton createButton = new JButton("Create");
        createButton.addActionListener(e -> onCreate());
        form.add(createButton);
        getRootPane().setDefaultButton(createButton);

        JButton processButton = new JButton("Process");
        processButton.addActionListener(e -> onProcess());
        form.add(processButton);

        JPanel status = new JPanel(new FlowLayout(FlowLayout.LEFT));
        status.add(selectedKmzLabel);

        add(form, BorderLayout.NORTH);
        add(new JScrollPane(new JTable(tableModel)), BorderLayout.CENTER);
        add(status, BorderLayout.SOUTH);

        setSize(520, 350);
        setLocationRelativeTo(null);
    }

    private void onProcess() {
        if (events.size() == 0) {
            JOptionPane.showMessageDialog(this, "Create at least one event before processing.",
                    "No events", JOptionPane.WARNING_MESSAGE);
            return;
        }
        KmzRepository repository = new KmzRepository();
        KmzSelectionFrame page = new KmzSelectionFrame(repository, file -> processKmz(repository, file));
        page.setLocationRelativeTo(this);
        page.setVisible(true);
    }

    /** Places the current events on the selected KMZ and saves the result in upload/OTDR. */
    private void processKmz(KmzRepository repository, File file) {
        selectedKmz = file;
        selectedKmzLabel.setText("Selected KMZ: " + file.getName());
        try {
            ProcessingResult result = new KmzProcessor().process(file, events, repository.getOutputDir());

            StringBuilder msg = new StringBuilder();
            msg.append("Saved: ").append(result.getOutputFile()).append('\n');
            msg.append("Events placed: ").append(result.getPlacedCount()).append(" of ").append(events.size()).append('\n');
            msg.append(String.format(Locale.ROOT, "Route length: %.3f km, scale (route/fiber): %.4f%s",
                    result.getRouteLengthKm(), result.getScale(),
                    result.isScaledToFiberEnd() ? "" : " (no fiberEnd event: locations used as route km)"));
            if (!result.getSkipped().isEmpty()) {
                msg.append("\n\nOutside the route, not added:");
                for (OtdrEvent e : result.getSkipped()) {
                    msg.append("\n  ").append(e.getLocation()).append(" km (").append(e.getType()).append(')');
                }
            }
            JOptionPane.showMessageDialog(this, msg.toString(), "Processing done",
                    result.getSkipped().isEmpty() ? JOptionPane.INFORMATION_MESSAGE : JOptionPane.WARNING_MESSAGE);
        } catch (IOException | RuntimeException ex) {
            JOptionPane.showMessageDialog(this, "Could not process " + file.getName() + ":\n" + ex.getMessage(),
                    "Processing failed", JOptionPane.ERROR_MESSAGE);
        }
    }

    private void onCreate() {
        float location;
        try {
            location = Float.parseFloat(locationField.getText().trim().replace(',', '.'));
        } catch (NumberFormatException ex) {
            JOptionPane.showMessageDialog(this, "Location must be a number (float).",
                    "Invalid location", JOptionPane.ERROR_MESSAGE);
            locationField.requestFocusInWindow();
            return;
        }
        EventType type = (EventType) typeCombo.getSelectedItem();
        OtdrEvent event = events.add(location, type);
        tableModel.addRow(new Object[] {event.getLocation(), event.getType()});
        locationField.setText("");
        locationField.requestFocusInWindow();
    }

}
