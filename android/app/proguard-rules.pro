# What R8 may not rename or drop in the release build (docs/native-release.md › R8). Capacitor brings the rules for the
# plugins and their methods, the libraries of Google and SQLite theirs, and Android those for the manifest.

# A build without a Firebase key leaves Firebase out; PushToken and PushService expect that. With a key it is there.
-dontwarn com.google.android.gms.cloudmessaging.**
# A crash report names lines; the mapping file turns them back into the source.
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile
