import com.android.aapt.Resources.XmlNode;
import java.io.OutputStream;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.TreeSet;
import java.util.jar.JarFile;

// JDK source-file mode. Bazaar Bundle Signer already contains Android's manifest protobuf reader.
class VerifyBundle {
    public static void main(String[] args) throws Exception {
        var abis = new TreeSet<String>();
        var signers = new TreeSet<String>();
        String packageId = "";
        int versionCode = 0;
        try (var jar = new JarFile(args[0], true)) {
            var entries = jar.entries();
            while (entries.hasMoreElements()) {
                var entry = entries.nextElement();
                var name = entry.getName();
                if (entry.isDirectory() || name.startsWith("META-INF/")) continue;
                if (name.startsWith("base/lib/") && name.endsWith(".so")) {
                    abis.add(name.split("/")[2]);
                }

                // Reading to EOF checks the entry digest and makes its signers available.
                try (var input = jar.getInputStream(entry)) {
                    if (name.equals("base/manifest/AndroidManifest.xml")) {
                        var manifest = XmlNode.parseFrom(input).getElement();
                        for (var attr : manifest.getAttributeList()) {
                            if (attr.getName().equals("package") && attr.getNamespaceUri().isEmpty()) {
                                packageId = attr.getValue();
                            }
                            if (attr.getName().equals("versionCode")
                                    && attr.getNamespaceUri().equals("http://schemas.android.com/apk/res/android")) {
                                versionCode = attr.getCompiledItem().getPrim().getIntDecimalValue();
                            }
                        }
                    }
                    input.transferTo(OutputStream.nullOutputStream());
                }
                var signatures = entry.getCodeSigners();
                if (signatures == null || signatures.length != 1) throw new SecurityException();
                var cert = signatures[0].getSignerCertPath().getCertificates().get(0);
                var hash = MessageDigest.getInstance("SHA-256").digest(cert.getEncoded());
                signers.add(HexFormat.of().formatHex(hash));
            }
        }
        if (signers.size() != 1) throw new SecurityException();
        System.out.println(packageId);
        System.out.println(versionCode);
        System.out.println(String.join(" ", abis));
        System.out.println(signers.first());
    }
}
