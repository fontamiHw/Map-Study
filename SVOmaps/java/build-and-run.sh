#!/usr/bin/env bash
# Compile and run from SVOmaps/java (requires a JDK 11+: javac on PATH)
# Dependency jars (GeographicLib, javaapiforkml + JAXB) are in lib/
set -e
cd "$(dirname "$0")"
mkdir -p out
javac -cp "lib/*" -d out src/OTDR/model/*.java src/ui/*.java src/main/*.java
java -cp "out:lib/*" src.main.App
