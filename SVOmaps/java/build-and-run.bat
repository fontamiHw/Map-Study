@echo off
rem Compile and run from SVOmaps\java (requires a JDK 11+: javac on PATH)
rem Dependency jars (GeographicLib, javaapiforkml + JAXB) are in lib\
cd /d "%~dp0"
if not exist out mkdir out
javac -cp "lib\*" -d out src\OTDR\model\*.java src\ui\*.java src\main\*.java || exit /b 1
java -cp "out;lib\*" src.main.App
