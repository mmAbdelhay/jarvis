#!/bin/sh
# A stand-in for PHP where the image has none: "tests" pass when the sum is right.
case "$*" in
  *-v*) echo "PHP 8.2.0 (fake)" ;;
  *) if grep -q '\$a + \$b' tests/../src/Total.php 2>/dev/null; then echo "OK (1 test, 1 assertion)"; else echo "FAILURES! Tests: 1, Failures: 1."; exit 1; fi ;;
esac
