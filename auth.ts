import NextAuth from "next-auth";
import Google from "next-auth/providers/google";

export const { handlers, auth, signIn, signOut } = NextAuth({
  providers: [
    Google({
      clientId: process.env.AUTH_GOOGLE_ID || "",
      clientSecret: process.env.AUTH_GOOGLE_SECRET || "",
    }),
  ],
  session: {
    strategy: "jwt",
  },
  // trustHost: true, // Removed to avoid type error if types are old, or we'll see if it's needed later.
  callbacks: {
    jwt({ token, user, profile }) {
      if (user) {
        if (user.id) token.sub = user.id;
        if (user.email) token.email = user.email;
        if (user.name) token.name = user.name;
        const pic =
          user.image ??
          (profile && typeof (profile as Record<string, unknown>).picture === "string"
            ? ((profile as Record<string, unknown>).picture as string)
            : undefined);
        if (pic) token.picture = pic;
      }
      return token;
    },
    session({ session, token }) {
      if (session.user) {
        if (typeof token.email === "string") session.user.email = token.email;
        if (typeof token.name === "string") session.user.name = token.name;
        if (typeof token.picture === "string") session.user.image = token.picture;
      }
      return session;
    },
  },
});
