#!/bin/sh
# until-input-closes.sh <command> [argument]...
#
# Runs a command, and ends it with everything it has started as soon as its
# input closes. That happens on request, and when the program that asked for the
# command is gone. Two seconds later, it kills what ignored the first signal.
#
# "kill 0" ends the whole process group, so start this in a group of its own.
exec 3<&0
{ read -r line <&3; trap '' TERM; kill 0; sleep 2; kill -KILL 0; } >/dev/null 2>&1 &
exec "$@" 3<&- </dev/null
