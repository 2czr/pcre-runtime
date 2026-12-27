import { cpSync, readdirSync } from 'node:fs'
for (const name of readdirSync('build'))
  cpSync('build/' + name + '/src', 'packages/' + name + '/dist', { recursive: true })
import { build } from 'esbuild'
import { parse, compileScript } from 'vue/compiler-sfc'
import { readFileSync } from 'node:fs'
cpSync('packages/http/src/console.html', 'packages/http/dist/console.html')
await build({
  entryPoints: ['packages/http/src/console.js'],
  bundle: true,
  banner: {
    js:
      '/*! Vue 3\n' +
      readFileSync(new URL('./LICENSE', import.meta.resolve('vue/package.json')), 'utf8') +
      '\n*/',
  },
  minify: true,
  format: 'esm',
  outfile: 'packages/http/dist/console.js',
  define: {
    'process.env.NODE_ENV': '"production"',
    __VUE_OPTIONS_API__: 'false',
    __VUE_PROD_DEVTOOLS__: 'false',
    __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false',
  },
  plugins: [
    {
      name: 'console-sfc',
      setup(builder) {
        builder.onLoad({ filter: /\.vue$/ }, ({ path }) => {
          const { descriptor, errors } = parse(readFileSync(path, 'utf8'), { filename: path })
          if (errors.length) throw errors[0]
          return {
            contents: compileScript(descriptor, { id: 'history', inlineTemplate: true }).content,
            loader: 'ts',
          }
        })
      },
    },
  ],
})
cpSync('packages/core/src/partitions.json', 'packages/core/dist/partitions.json')
