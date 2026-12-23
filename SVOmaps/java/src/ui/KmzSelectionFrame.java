package src.ui;

import src.OTDR.model.KmzRepository;

import javax.swing.BorderFactory;
import javax.swing.DefaultListModel;
import javax.swing.JButton;
import javax.swing.JFrame;
import javax.swing.JLabel;
import javax.swing.JList;
import javax.swing.JPanel;
import javax.swing.JScrollPane;
import javax.swing.ListSelectionModel;
import java.awt.BorderLayout;
import java.awt.FlowLayout;
import java.io.File;
import java.util.List;
import java.util.function.Consumer;

/** Page listing the KMZ files in SVOmaps/upload; exactly one can be selected. */
public class KmzSelectionFrame extends JFrame {
    private final KmzRepository repository;
    private final List<File> files;
    private final JList<String> list;
    private final JButton selectButton = new JButton("Select");

    /** @param onSelected called with the chosen file when the user confirms */
    public KmzSelectionFrame(KmzRepository repository, Consumer<File> onSelected) {
        super("Select a KMZ file");
        this.repository = repository;
        this.files = repository.listKmzFiles();
        setDefaultCloseOperation(DISPOSE_ON_CLOSE);

        DefaultListModel<String> model = new DefaultListModel<String>();
        for (File f : files) {
            model.addElement(repository.relativeName(f));
        }
        list = new JList<String>(model);
        list.setSelectionMode(ListSelectionModel.SINGLE_SELECTION);
        list.addListSelectionListener(e -> selectButton.setEnabled(!list.isSelectionEmpty()));

        String header = files.isEmpty()
                ? "No KMZ files found in " + repository.getUploadDir()
                : "KMZ files in " + repository.getUploadDir() + ":";
        JLabel headerLabel = new JLabel(header);
        headerLabel.setBorder(BorderFactory.createEmptyBorder(8, 8, 8, 8));

        selectButton.setEnabled(false);
        selectButton.addActionListener(e -> {
            int index = list.getSelectedIndex();
            if (index >= 0) {
                onSelected.accept(files.get(index));
                dispose();
            }
        });
        JButton cancelButton = new JButton("Cancel");
        cancelButton.addActionListener(e -> dispose());

        JPanel buttons = new JPanel(new FlowLayout(FlowLayout.RIGHT));
        buttons.add(selectButton);
        buttons.add(cancelButton);

        add(headerLabel, BorderLayout.NORTH);
        add(new JScrollPane(list), BorderLayout.CENTER);
        add(buttons, BorderLayout.SOUTH);

        setSize(500, 350);
    }
}
