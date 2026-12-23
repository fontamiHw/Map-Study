package ui;

import OTDR.model.EventType;
import OTDR.model.KmzRepository;
import OTDR.model.OtdrEvent;
import OTDR.model.OtdrEvents;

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
import javax.swing.SwingUtilities;
import javax.swing.table.DefaultTableModel;
import java.awt.BorderLayout;
import java.awt.FlowLayout;
import java.io.File;

/** Main window: lets the user create OtdrEvent entries and shows the current list. */
public class OtdrEventsFrame extends JFrame {
    private final OtdrEvents events = new OtdrEvents();
    private final JLabel selectedKmzLabel = new JLabel("Selected KMZ: (none)");
    private File selectedKmz;

    private final JTextField locationField = new JTextField(10);
    private final JComboBox<EventType> typeCombo = new JComboBox<EventType>(EventType.values());
    private final DefaultTableModel tableModel = new DefaultTableModel(new Object[] {"Location", "Type"}, 0) {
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
        form.add(new JLabel("Location:"));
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
        KmzSelectionFrame page = new KmzSelectionFrame(new KmzRepository(), file -> {
            selectedKmz = file;
            selectedKmzLabel.setText("Selected KMZ: " + file.getName());
        });
        page.setLocationRelativeTo(this);
        page.setVisible(true);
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

    public static void main(String[] args) {
        SwingUtilities.invokeLater(() -> new OtdrEventsFrame().setVisible(true));
    }
}
