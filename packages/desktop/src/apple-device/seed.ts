// The smallest app there is. Xcode's command line builds it with the person's account, and Apple's
// permission for it (certificate, device, 7 days) is what Jarvis itself is then signed with.
export const SEED_SOURCE = "int main(void) { return 0; }\n";

export const SEED_PROJECT = `// !$*UTF8*$!
{
  archiveVersion = 1;
  classes = {};
  objectVersion = 56;
  objects = {
    A1 = {isa = PBXFileReference; lastKnownFileType = sourcecode.c.c; path = main.c; sourceTree = "<group>"; };
    A2 = {isa = PBXFileReference; explicitFileType = wrapper.application; path = Seed.app; sourceTree = BUILT_PRODUCTS_DIR; };
    A3 = {isa = PBXBuildFile; fileRef = A1; };
    A4 = {isa = PBXGroup; children = (A1, A2); sourceTree = "<group>"; };
    A5 = {isa = PBXSourcesBuildPhase; buildActionMask = 2147483647; files = (A3); runOnlyForDeploymentPostprocessing = 0; };
    A6 = {isa = XCBuildConfiguration; name = Release; buildSettings = {SDKROOT = iphoneos; IPHONEOS_DEPLOYMENT_TARGET = 16.0; CODE_SIGN_STYLE = Automatic; }; };
    A7 = {isa = XCConfigurationList; buildConfigurations = (A6); defaultConfigurationName = Release; };
    A8 = {isa = XCBuildConfiguration; name = Release; buildSettings = {PRODUCT_NAME = Seed; GENERATE_INFOPLIST_FILE = YES; TARGETED_DEVICE_FAMILY = "1,2"; CURRENT_PROJECT_VERSION = 1; MARKETING_VERSION = 1.0; }; };
    A9 = {isa = XCConfigurationList; buildConfigurations = (A8); defaultConfigurationName = Release; };
    B1 = {isa = PBXNativeTarget; name = Seed; productName = Seed; productType = "com.apple.product-type.application"; productReference = A2; buildConfigurationList = A9; buildPhases = (A5); buildRules = (); dependencies = (); };
    B2 = {isa = PBXProject; attributes = {}; buildConfigurationList = A7; compatibilityVersion = "Xcode 14.0"; developmentRegion = en; hasScannedForEncodings = 0; knownRegions = (en, Base); mainGroup = A4; projectDirPath = ""; projectRoot = ""; targets = (B1); };
  };
  rootObject = B2;
}
`;
