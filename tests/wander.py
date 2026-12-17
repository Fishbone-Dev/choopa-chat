# Test helper: lets the picture's delay drift between 20 and 55 ms each way, a
# millisecond at a time like a queue filling and draining, with nothing lost
# (run.sh, WANDER=1). Runs inside the test's private network.
import random, subprocess, sys, time
loss, now, goal, end = sys.argv[1], 25, 25, time.time() + float(sys.argv[2])
while time.time() < end:
    if now == goal: goal = random.randint(20, 55)
    now += 1 if goal > now else -1
    subprocess.run(['tc', 'qdisc', 'change', 'dev', 'lo', 'parent', '1:1', 'netem', 'delay', f'{now}ms', 'loss', f'{loss}%'])
    time.sleep(0.1)
