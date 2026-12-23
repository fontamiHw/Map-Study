@echo off
rem Compile and run from SVOmaps\java (requires a JDK: javac on PATH)
cd /d "%~dp0"
if not exist out mkdir out
javac -d out OTDR\model\*.java ui\*.java || exit /b 1
java -cp out ui.OtdrEventsFrame
