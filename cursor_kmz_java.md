Yes, you can do it in Java, and with good precision along the route line. But the location can't be "exact" in the real world, and the reason is the data, not the Java side.

**The calculation**
1. Read the track from the KMZ, which is a zip containing a KML. Take the coordinates of the `LineString` or `gx:Track`.
2. Compute the cumulative distance along the line, then find the point at distance *d* km and interpolate between the two neighbouring vertices.
3. Add a `Placemark` per event to the KML and re-zip it. Keep the other entries of the zip, such as icons.

**Libraries**
- **GeographicLib-Java** (`net.sf.geographiclib`) is the one I'd pick. It gives geodesic distances on the WGS84 ellipsoid, accurate to nanometres. It has both the distance between two points and "the point at distance *s* from here in direction *az*".
- **JTS** (`LengthIndexedLine`) also finds "the point at length d" on a line. It works in a planar space, so you'd have to project to UTM first (with proj4j or GeoTools). That is more work for no benefit.
- **Apache SIS** or **GeoTools** can do the same, but they are heavy for this.
- To parse and write KML, you can use JAK (`de.micromata.jak`), or plain StAX/JAXB. For the zip, `java.util.zip` is enough.
- The web UI already computes the cumulative distance of each point along the track (`computeRoute` in `kml-parser.js`). The same algorithm ports directly to Java.

**Why the result is not exact**
- **Optical length is not route length.** The OTDR measures km of fiber. The KMZ gives km of ground route. Helical cable stranding, slack loops, coils at joints and the IOR setting make the fiber longer than the route, typically by a few percent. An event at 12.345 km of fiber can be at roughly 12.0 km on the route, so the error can reach hundreds of metres on long spans.
- **The OTDR resolution is not its accuracy.** Three decimals means 1 m resolution. The real accuracy is tens of metres, because of IOR, the pulse width, and the launch fiber and patch cords at the start (the start offset).
- **The KMZ can be imprecise.** It may be a hand-drawn path, a simplified GPS track, or have several separate parts. It may also run in the opposite direction, which is why the UI has a `reversed` flag.

**How to get a good result**
- Calibrate with a scale factor. The scan has the fiber-end location, and the route has a total length, so use `scale = routeLength / fiberEnd`.
- Optionally add a start offset for the in-station fiber.
- If the KMZ has known landmarks (splices, manholes) that match OTDR events, use them as anchors and scale piecewise between them. This is the biggest accuracy gain.
- Handle the direction: use the `reversed` flag of the degree route, or the scan direction.

**Result:** with the scale and anchors, the placement is plausible to tens of metres. It is good enough for "dig here" on the map, but not a surveyed position. Without the scale, it can be off by far more.

I haven't written any code, as you asked. Whether you do this in the Java backend or reuse the UI's distance logic is your decision.