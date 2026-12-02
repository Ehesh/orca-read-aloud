#!/usr/bin/env python3
"""An MPRIS player for the words this plugin speaks.

Dictation apps pause "background audio" by asking every org.mpris.MediaPlayer2 player on the
session bus to pause. mpv has no MPRIS, so without this the reader keeps talking over the
microphone. The worker writes the playback status down a unix socket; Pause/Play come back up it.

Usage: mpris-bridge.py --socket <path to the worker's unix socket>
"""

import argparse
import json
import socket
import sys
import time

import gi

gi.require_version('Gio', '2.0')
from gi.repository import Gio, GLib  # noqa: E402

NAME = 'org.mpris.MediaPlayer2.ReadAloud'
PATH = '/org/mpris/MediaPlayer2'
PLAYER = 'org.mpris.MediaPlayer2.Player'
ROOT = 'org.mpris.MediaPlayer2'
PROPERTIES = 'org.freedesktop.DBus.Properties'

XML = """
<node>
  <interface name="org.mpris.MediaPlayer2">
    <method name="Raise"/>
    <method name="Quit"/>
    <property name="CanQuit" type="b" access="read"/>
    <property name="CanRaise" type="b" access="read"/>
    <property name="HasTrackList" type="b" access="read"/>
    <property name="Identity" type="s" access="read"/>
    <property name="DesktopEntry" type="s" access="read"/>
    <property name="SupportedUriSchemes" type="as" access="read"/>
    <property name="SupportedMimeTypes" type="as" access="read"/>
  </interface>
  <interface name="org.mpris.MediaPlayer2.Player">
    <method name="Next"/>
    <method name="Previous"/>
    <method name="Pause"/>
    <method name="PlayPause"/>
    <method name="Stop"/>
    <method name="Play"/>
    <method name="Seek">
      <arg direction="in" type="x" name="Offset"/>
    </method>
    <property name="PlaybackStatus" type="s" access="read"/>
    <property name="CanPlay" type="b" access="read"/>
    <property name="CanPause" type="b" access="read"/>
    <property name="CanGoNext" type="b" access="read"/>
    <property name="CanGoPrevious" type="b" access="read"/>
    <property name="CanSeek" type="b" access="read"/>
    <property name="CanControl" type="b" access="read"/>
    <property name="Metadata" type="a{sv}" access="read"/>
  </interface>
</node>
"""


def log(message):
    print(f'mpris-bridge: {message}', file=sys.stderr, flush=True)


class Player:
    def __init__(self, connection, outbox):
        self.connection = connection
        self.outbox = outbox
        self.status = 'Stopped'

    def set_status(self, status):
        if status == self.status:
            return
        self.status = status
        self.connection.emit_signal(
            None,
            PATH,
            PROPERTIES,
            'PropertiesChanged',
            GLib.Variant(
                '(sa{sv}as)',
                (PLAYER, {'PlaybackStatus': GLib.Variant('s', status)}, []),
            ),
        )

    def method(self, _connection, _sender, _path, _interface, name, _params, invocation):
        if name == 'Pause':
            self.outbox('pause')
        elif name in ('Play', 'PlayPause'):
            self.outbox('play')
        elif name == 'Stop':
            self.outbox('stop')
        # Everything else (Next, Previous, Seek, Raise, Quit) is ours to ignore.
        invocation.return_value(None)

    def get(self, _connection, _sender, _path, interface, prop):
        if interface == PLAYER:
            if prop == 'PlaybackStatus':
                return GLib.Variant('s', self.status)
            if prop in ('CanPlay', 'CanPause', 'CanControl', 'CanGoNext', 'CanGoPrevious'):
                return GLib.Variant('b', True)
            if prop == 'CanSeek':
                return GLib.Variant('b', False)
            if prop == 'Metadata':
                return GLib.Variant(
                    'a{sv}',
                    {
                        'mpris:trackid': GLib.Variant('o', '/org/readaloud/track/0'),
                        'xesam:title': GLib.Variant('s', 'Read Aloud'),
                        'xesam:album': GLib.Variant('s', 'Orca'),
                    },
                )
        if interface == ROOT:
            if prop == 'Identity':
                return GLib.Variant('s', 'Read Aloud')
            if prop == 'DesktopEntry':
                return GLib.Variant('s', 'orca')
            if prop in ('CanQuit', 'CanRaise'):
                return GLib.Variant('b', False)
            if prop == 'HasTrackList':
                return GLib.Variant('b', False)
            if prop in ('SupportedUriSchemes', 'SupportedMimeTypes'):
                return GLib.Variant('as', [])
        return None


def connect(path, deadline):
    while time.monotonic() < deadline:
        probe = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        try:
            probe.connect(path)
            return probe
        except OSError:
            probe.close()
            time.sleep(0.05)
    return None


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--socket', required=True)
    parser.add_argument('--wait', type=float, default=10.0)
    args = parser.parse_args()

    channel = connect(args.socket, time.monotonic() + args.wait)
    if channel is None:
        log('the worker never opened its socket')
        return 1

    bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    node = Gio.DBusNodeInfo.new_for_xml(XML)

    def outbox(action):
        try:
            channel.sendall((json.dumps({'action': action}) + '\n').encode())
        except OSError:
            pass

    player = Player(bus, outbox)
    for interface in (ROOT, PLAYER):
        bus.register_object(PATH, node.lookup_interface(interface), player.method, player.get, None)

    loop = GLib.MainLoop()
    owned = {'ok': False}

    def acquired(_connection, name):
        owned['ok'] = True
        log(f'owning {name}')

    def lost(_connection, name):
        if owned['ok']:
            log(f'lost {name}')
            loop.quit()

    Gio.bus_own_name_on_connection(bus, NAME, Gio.BusNameOwnerFlags.NONE, acquired, lost)

    def read_source(_fd, condition):
        try:
            data = channel.recv(4096)
        except OSError:
            data = b''
        if not data:
            loop.quit()
            return False
        for line in data.splitlines():
            try:
                message = json.loads(line)
            except ValueError:
                continue
            if 'status' in message:
                player.set_status(message['status'])
            if message.get('quit'):
                loop.quit()
                return False
        return True

    GLib.io_add_watch(channel.fileno(), GLib.IOCondition.IN, read_source)

    # If another copy still owns the name (a worker that died without cleaning up), it disappears
    # within a moment; meanwhile say nothing and let the retry own it.
    def assert_owned():
        if not owned['ok'] and time.monotonic() > deadline:
            log('another player still owns the name')
            loop.quit()
            return False
        return not owned['ok']

    deadline = time.monotonic() + 5.0
    GLib.timeout_add(250, assert_owned)

    # The worker says hello with whatever it is doing right now.
    channel.sendall(b'{"action":"hello"}\n')
    loop.run()
    return 0


if __name__ == '__main__':
    sys.exit(main())
