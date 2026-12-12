const tooltip =
  "Setting title or ariaLabel on a DOM element creates a tooltip. Use Icon or IconButton for icons and visible text or aria-labelledby elsewhere.";

export const domTooltip = {
  meta: { type: "problem", schema: [] },
  create(context) {
    const services = context.sourceCode.parserServices;
    return {
      AssignmentExpression({ left, right }) {
        if (left.type !== "MemberExpression" || right.value === null) return;
        const key = left.computed ? left.property.value : left.property.name;
        if (key !== "title" && key !== "ariaLabel") return;
        const target = services.getTypeAtLocation(left.object);
        if (!target.getProperty("setAttribute")) return;
        if (
          key === "ariaLabel" &&
          context.filename.replaceAll("\\", "/").endsWith("/src/settings/ui/controls.obsidian.tsx") &&
          context.sourceCode.getAncestors(left).some((node) => node.type === "FunctionDeclaration" && node.id?.name === "setButtonIcon")
        )
          return;
        context.report({ node: left, message: tooltip });
      },
    };
  },
};
