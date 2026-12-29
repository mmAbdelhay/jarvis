# With `Frameworks` and `Kit` there (node scripts/ios-linux.mjs), Linux is in the app. Without them
# the module says this device cannot run it, and the app builds as before.
here = __dir__
whole = %w[Frameworks/Crate.xcframework Frameworks/slirp.xcframework Frameworks/glib.xcframework Kit/vmlinuz].all? do |part|
  File.exist?(File.join(here, part))
end

Pod::Spec.new do |s|
  s.name           = 'PhoneLinux'
  s.version        = '1.0.0'
  s.summary        = "Jarvis's own Linux on an iPhone or iPad."
  s.description    = 'A virtual arm64 computer that runs the same image as on Android.'
  s.license        = 'MIT'
  s.author         = 'Jarvis'
  s.homepage       = 'https://github.com/jarvis'
  s.platforms      = { :ios => '15.1' }
  s.swift_version  = '5.9'
  s.source         = { :git => '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  if whole
    s.source_files = '*.swift', 'Engine/**/*.{h,c,swift}'
    s.public_header_files = 'Engine/CodeRegion.h'
    s.vendored_frameworks = 'Frameworks/Crate.xcframework', 'Frameworks/slirp.xcframework', 'Frameworks/glib.xcframework'
    # Built for iOS 18: on an older one the app has to open without them.
    s.weak_frameworks = 'slirp', 'glib'
    s.resource_bundles = { 'PhoneLinuxKit' => ['Kit/*'] }
    s.pod_target_xcconfig = { 'OTHER_SWIFT_FLAGS' => '$(inherited) -DPHONE_LINUX' }
  else
    s.source_files = '*.swift'
  end
end
