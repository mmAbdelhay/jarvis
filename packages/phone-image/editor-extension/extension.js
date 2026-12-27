// Built into the phone image's code-server only (Dockerfile). VS Code has no setting for this.
const vscode = require("vscode");

exports.activate = (context) => {
  context.subscriptions.push(
    // With the side bar closed the activity bar is gone too, so this is the way back.
    vscode.commands.registerCommand("jarvisPhone.showFiles", () =>
      vscode.commands.executeCommand("workbench.view.explorer"),
    ),
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      const settings = vscode.workspace.getConfiguration("jarvisPhone");
      if (editor && settings.get("closeSideBarOnOpen")) {
        void vscode.commands.executeCommand("workbench.action.closeSidebar");
      }
    }),
  );
};
