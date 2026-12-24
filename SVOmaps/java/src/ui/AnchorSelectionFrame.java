package src.ui;

import src.OTDR.model.Anchor;
import src.OTDR.model.KmzPoint;
import src.OTDR.model.OtdrEvent;
import src.OTDR.model.OtdrEvents;

import javax.swing.BorderFactory;
import javax.swing.DefaultCellEditor;
import javax.swing.JButton;
import javax.swing.JComboBox;
import javax.swing.JFrame;
import javax.swing.JLabel;
import javax.swing.JOptionPane;
import javax.swing.JPanel;
import javax.swing.JScrollPane;
import javax.swing.JTable;
import javax.swing.table.DefaultTableModel;
import java.awt.BorderLayout;
import java.awt.FlowLayout;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.function.Consumer;

/**
 * Page listing the point placemarks of the selected KMZ with their distance along the route.
 * The user ticks the ones to use as anchors and gives, for each, the fiber location (km measured by
 * the OTDR) at that placemark. The fiber location can be picked from the events or typed.
 */
public class AnchorSelectionFrame extends JFrame {
    private static final int USE = 0;
    private static final int NAME = 1;
    private static final int ROUTE_KM = 2;
    private static final int OFF_ROUTE = 3;
    private static final int FIBER_KM = 4;

    private final List<KmzPoint> points;
    private final JTable table;
    private final DefaultTableModel model = new DefaultTableModel(
            new Object[] {"Anchor", "Placemark", "Route (km)", "Off route (m)", "Fiber location (km)"}, 0) {
        @Override
        public Class<?> getColumnClass(int column) {
            return column == USE ? Boolean.class : String.class;
        }

        @Override
        public boolean isCellEditable(int row, int column) {
            return column == USE || column == FIBER_KM;
        }
    };

    /**
     * @param onApply called with the chosen anchors (empty if none was ticked)
     */
    public AnchorSelectionFrame(OtdrEvents events, List<KmzPoint> points, String kmzName,
                                Consumer<List<Anchor>> onApply) {
        super("Anchors - " + kmzName);
        this.points = points;
        setDefaultCloseOperation(DISPOSE_ON_CLOSE);

        for (KmzPoint p : points) {
            // A KMZ already processed marks its anchors: show them ticked, with their OTDR distance.
            model.addRow(new Object[] {
                p.isAnchor(),
                p.getName(),
                Double.isNaN(p.getRouteKm()) ? "-" : String.format(Locale.ROOT, "%.3f", p.getRouteKm()),
                Double.isNaN(p.getOffsetM()) ? "-" : String.format(Locale.ROOT, "%.0f", p.getOffsetM()),
                p.isAnchor() ? String.format(Locale.ROOT, "%.3f", p.getAnchorFiberKm()) : ""
            });
        }

        // Editable combo: pick the location of an event, or type any value.
        JComboBox<String> fiberCombo = new JComboBox<String>();
        fiberCombo.setEditable(true);
        fiberCombo.addItem("");
        for (OtdrEvent e : events.getAll()) {
            fiberCombo.addItem(String.valueOf(e.getLocation()));
        }

        table = new JTable(model);
        table.setRowHeight(24);
        table.getColumnModel().getColumn(USE).setMaxWidth(60);
        table.getColumnModel().getColumn(NAME).setPreferredWidth(260);
        table.getColumnModel().getColumn(FIBER_KM).setCellEditor(new DefaultCellEditor(fiberCombo));

        JLabel help = new JLabel("<html>Tick the placemarks to use as anchors and enter the fiber location (km on the OTDR)"
                + " at each of them. The scale is then calibrated between the anchors, so events are placed more"
                + " accurately along the whole route.<br>An event at an anchor's fiber location is placed exactly on its placemark."
                + " Leave everything unticked to use the plain scale.<br>Anchors are saved in the KMZ (with an anchor emoji), so"
                + " they are already ticked when you open that KMZ again.</html>");
        help.setBorder(BorderFactory.createEmptyBorder(8, 8, 8, 8));

        JButton apply = new JButton("Apply");
        apply.addActionListener(e -> onApplyPressed(onApply));
        JButton cancel = new JButton("Cancel");
        cancel.addActionListener(e -> dispose());

        JPanel buttons = new JPanel(new FlowLayout(FlowLayout.RIGHT));
        buttons.add(apply);
        buttons.add(cancel);

        add(help, BorderLayout.NORTH);
        add(new JScrollPane(table), BorderLayout.CENTER);
        add(buttons, BorderLayout.SOUTH);

        setSize(780, 420);
    }

    private void onApplyPressed(Consumer<List<Anchor>> onApply) {
        if (table.isEditing()) {
            table.getCellEditor().stopCellEditing();
        }
        List<Anchor> anchors = new ArrayList<Anchor>();
        for (int row = 0; row < points.size(); row++) {
            if (!Boolean.TRUE.equals(model.getValueAt(row, USE))) {
                continue;
            }
            String text = String.valueOf(model.getValueAt(row, FIBER_KM)).trim().replace(',', '.');
            double fiberKm;
            try {
                fiberKm = Double.parseDouble(text);
                if (fiberKm < 0 || Double.isNaN(fiberKm) || Double.isInfinite(fiberKm)) {
                    throw new NumberFormatException();
                }
            } catch (NumberFormatException ex) {
                JOptionPane.showMessageDialog(this,
                        "Enter a valid fiber location (km) for the anchor '" + points.get(row).getName() + "'.",
                        "Invalid anchor", JOptionPane.ERROR_MESSAGE);
                table.changeSelection(row, FIBER_KM, false, false);
                return;
            }
            anchors.add(new Anchor(points.get(row), fiberKm));
        }
        dispose();
        onApply.accept(anchors);
    }
}
