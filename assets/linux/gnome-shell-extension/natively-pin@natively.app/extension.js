// Natively overlay pin: GNOME Shell on Wayland ignores a client's request to
// stay above other windows, so Natively asks the Shell itself. Exposes one
// method on the session bus, under the Shell's own name:
//   org.gnome.Shell  /app/natively/Pin  app.natively.Pin.MakeAbove(u pid, s title) -> u count
// It acts only on windows of that pid whose title is exactly `title`, and
// returns how many it pinned. It reads and returns nothing else.
import Gio from 'gi://Gio';
import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';

const IFACE = `<node>
  <interface name="app.natively.Pin">
    <method name="MakeAbove">
      <arg type="u" direction="in" name="pid"/>
      <arg type="s" direction="in" name="title"/>
      <arg type="u" direction="out" name="count"/>
    </method>
  </interface>
</node>`;

export default class NativelyPin extends Extension {
    enable() {
        this._dbus = Gio.DBusExportedObject.wrapJSObject(IFACE, this);
        this._dbus.export(Gio.DBus.session, '/app/natively/Pin');
    }

    disable() {
        this._dbus?.unexport();
        this._dbus = null;
    }

    MakeAbove(pid, title) {
        let count = 0;
        for (const actor of global.get_window_actors()) {
            const win = actor.get_meta_window();
            if (!win || win.get_pid() !== pid || win.get_title() !== title) continue;
            win.make_above();
            win.stick(); // every workspace, like KWin's onAllDesktops
            count++;
        }
        return count;
    }
}
