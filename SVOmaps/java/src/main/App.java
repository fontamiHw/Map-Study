package src.main;


import javax.swing.SwingUtilities;

import src.ui.OtdrEventsFrame;

public class App {
    public static void main(String[] args) throws Exception {
        SwingUtilities.invokeLater(() -> new OtdrEventsFrame().setVisible(true));
    }
}
