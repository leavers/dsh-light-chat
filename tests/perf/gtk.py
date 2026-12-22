"""Expose one ephemeral WebKitGTK page to the shared benchmark driver."""

import json
import socket
from pathlib import Path

import gi

gi.require_version("Gtk", "4.0")
gi.require_version("WebKit", "6.0")
from gi.repository import GLib, Gtk, WebKit


def reply(**message):
    print("PERF " + json.dumps(message), flush=True)


def result(view, operation):
    try:
        value = view.evaluate_javascript_finish(operation).to_string()
        reply(value=json.loads(value))
    except (GLib.Error, ValueError) as error:
        reply(error=str(error))


def run():
    window = Gtk.Window()
    window.set_default_size(1250, 780)
    view = WebKit.WebView(network_session=WebKit.NetworkSession.new_ephemeral())
    window.set_child(view)
    window.present()
    loop = GLib.MainLoop()
    connection = socket.socket(socket.AF_UNIX)
    connection.connect("driver.sock")
    commands = connection.makefile("r")

    def command(stream, condition):
        if condition & GLib.IO_HUP or not (line := stream.readline()):
            loop.quit()
            return False
        js = f"JSON.stringify({json.loads(line)})"
        view.evaluate_javascript(js, -1, None, None, None, result)
        return True

    def loaded(_view, event):
        if event == WebKit.LoadEvent.FINISHED:
            version = (
                WebKit.get_major_version(),
                WebKit.get_minor_version(),
                WebKit.get_micro_version(),
            )
            reply(value=".".join(map(str, version)))
            GLib.io_add_watch(
                commands, GLib.PRIORITY_DEFAULT, GLib.IO_IN | GLib.IO_HUP, command
            )

    view.connect("load-changed", loaded)
    view.connect("web-process-terminated", lambda *_: loop.quit())
    view.load_uri(Path("url").read_text())
    loop.run()
    commands.close()
    connection.close()
    window.destroy()


if __name__ == "__main__":
    run()
