# Test helper: a plain TCP download over 127.0.0.1 for the given number of seconds,
# to compete with a call on the simulated line (run.sh, COMPETE=1).
import socket, sys, threading, time
srv = socket.socket(); srv.bind(('127.0.0.1', 0)); srv.listen()
def drain():
    c, _ = srv.accept()
    while c.recv(65536): pass
threading.Thread(target=drain, daemon=True).start()
c = socket.create_connection(srv.getsockname())
data, end = b'x' * 65536, time.time() + float(sys.argv[1])
while time.time() < end: c.send(data)
