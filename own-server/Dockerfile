# syntax=docker/dockerfile:1

# Equal to .node-version. For a new digest: docker buildx imagetools inspect <image>
ARG NODE_IMAGE=node:26.15.1-alpine3.24@sha256:dd6f241b9c59c6b93629e3b597f4581a834bce342b9834a68cd6cb264abe113f

FROM ${NODE_IMAGE} AS build
WORKDIR /src
# Equal to packageManager in package.json.
RUN npm install --global pnpm@12.31.0
# Before the source, so a change to the code keeps this layer. Add the package.json of each new
# package. No scripts, because the one of this repo needs Git.
RUN --mount=type=bind,source=package.json,target=package.json \
    --mount=type=bind,source=pnpm-workspace.yaml,target=pnpm-workspace.yaml \
    --mount=type=bind,source=pnpm-lock.yaml,target=pnpm-lock.yaml \
    --mount=type=bind,source=apps/app/package.json,target=apps/app/package.json \
    --mount=type=secret,id=npmrc,target=/root/.npmrc,required=false \
    --mount=type=cache,id=pnpm,target=/var/cache/pnpm \
    pnpm install --frozen-lockfile --ignore-scripts --store-dir /var/cache/pnpm
COPY . .
RUN cd apps/app && pnpm exec vp build --mode production

FROM ${NODE_IMAGE} AS runtime
WORKDIR /app
ENV NODE_ENV=production
# One file of code, the files for the browser and the migrations. No node_modules.
COPY --link --from=build --chown=1000:1000 /src/apps/app/dist/app ./
# The user `node` of the image.
USER 1000:1000
EXPOSE 3000
# Last, so a new commit changes only this layer.
ARG GIT_SHA=unknown
ENV GIT_SHA=$GIT_SHA
ENTRYPOINT ["node", "main.js"]
CMD ["serve"]
